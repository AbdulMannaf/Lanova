package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"lanova/desktop/internal/activity"
	"lanova/desktop/internal/auth"
	"lanova/desktop/internal/db"
	"lanova/desktop/internal/server"
)

// fakePower records commands instead of shutting anything down.
type fakePower struct {
	mu                   sync.Mutex
	supported            bool
	scheduled, cancelled int
}

func (f *fakePower) Supported() bool { return f.supported }
func (f *fakePower) Schedule() error { f.mu.Lock(); f.scheduled++; f.mu.Unlock(); return nil }
func (f *fakePower) Cancel() error   { f.mu.Lock(); f.cancelled++; f.mu.Unlock(); return nil }
func (f *fakePower) counts() (int, int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.scheduled, f.cancelled
}

func newShutdownAPI(t *testing.T, allow *bool, p *fakePower) *API {
	t.Helper()
	d, err := db.OpenSQLite(context.Background(), filepath.Join(t.TempDir(), "lanova.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	h := New(Deps{Status: func() server.Status { return server.Status{} }, Activity: activity.New(d), DB: d,
		AllowRemoteShutdown: func() bool { return *allow }, Power: p})
	h.api.shutdown.pollEvery = 5 * time.Millisecond
	h.api.live.started = true // no folder polling in this test
	return h.api
}

func ctxFor(u *auth.User) *reqCtx {
	return &reqCtx{user: u, sess: &auth.Session{}, ip: "192.168.1.50"}
}

var (
	adminUser  = &auth.User{ID: 1, Username: "root", IsRoot: true}
	roleAdmin  = &auth.User{ID: 2, Username: "ada", Roles: []auth.Role{{Slug: "administrator"}}}
	editorUser = &auth.User{ID: 3, Username: "eve", Roles: []auth.Role{{Slug: "editor"}}}
)

func call(a *API, h func(http.ResponseWriter, *http.Request, *reqCtx), c *reqCtx, method, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, "/api/host/shutdown", strings.NewReader(body))
	w := httptest.NewRecorder()
	h(w, r, c)
	return w
}

func waitFor(t *testing.T, cond func() bool) {
	t.Helper()
	for i := 0; i < 400; i++ {
		if cond() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("condition not reached")
}

func TestShutdownGating(t *testing.T) {
	allow := false
	p := &fakePower{supported: true}
	a := newShutdownAPI(t, &allow, p)

	if a.shutdownInfo(ctxFor(adminUser)).Available {
		t.Fatal("available while the setting is off")
	}
	if w := call(a, a.requestShutdown, ctxFor(adminUser), "POST", `{"afterTasks":false}`); w.Code != 403 || !strings.Contains(w.Body.String(), `"forbidden"`) {
		t.Fatalf("setting off: %d %s", w.Code, w.Body)
	}
	allow = true
	if w := call(a, a.requestShutdown, ctxFor(editorUser), "POST", `{"afterTasks":false}`); w.Code != 403 {
		t.Fatalf("non-admin: %d", w.Code)
	}
	if a.shutdownInfo(ctxFor(editorUser)).Available || !a.shutdownInfo(ctxFor(roleAdmin)).Available {
		t.Fatal("available must follow the admin role")
	}
	p.supported = false
	if a.shutdownInfo(ctxFor(adminUser)).Available {
		t.Fatal("available on an unsupported OS")
	}
	if w := call(a, a.requestShutdown, ctxFor(adminUser), "POST", `{"afterTasks":false}`); w.Code != 403 {
		t.Fatalf("unsupported: %d", w.Code)
	}
	if s, _ := p.counts(); s != 0 {
		t.Fatal("nothing may be scheduled")
	}
}

func TestShutdownImmediateConflictAndCancel(t *testing.T) {
	allow := true
	p := &fakePower{supported: true}
	a := newShutdownAPI(t, &allow, p)
	sub := a.live.subscribe(nil)
	defer a.live.unsubscribe(sub)

	w := call(a, a.requestShutdown, ctxFor(roleAdmin), "POST", `{"afterTasks":false}`)
	if w.Code != http.StatusAccepted {
		t.Fatalf("request: %d %s", w.Code, w.Body)
	}
	var st shutdownState
	json.Unmarshal(w.Body.Bytes(), &st)
	if st.StartsAt == nil || st.AfterTasks || st.RequestedBy != "ada" {
		t.Fatalf("state: %+v", st)
	}
	if s, _ := p.counts(); s != 1 {
		t.Fatalf("scheduled %d times", s)
	}
	if m, ok := recv(t, sub); !ok || m.event != "hostShutdown" || !strings.Contains(m.data, "startsAt") {
		t.Fatalf("event: %+v", m)
	}
	if w := call(a, a.requestShutdown, ctxFor(adminUser), "POST", `{"afterTasks":true}`); w.Code != 409 || !strings.Contains(w.Body.String(), "already_scheduled") {
		t.Fatalf("second request: %d %s", w.Code, w.Body)
	}
	if w := call(a, a.cancelShutdown, ctxFor(editorUser), "DELETE", ""); w.Code != 403 {
		t.Fatalf("non-admin cancel: %d", w.Code)
	}
	if w := call(a, a.cancelShutdown, ctxFor(adminUser), "DELETE", ""); w.Code != 204 {
		t.Fatalf("cancel: %d", w.Code)
	}
	if _, c := p.counts(); c != 1 {
		t.Fatal("the OS countdown must be cancelled")
	}
	if m, ok := recv(t, sub); !ok || m.data != "null" {
		t.Fatalf("cancel event: %+v", m)
	}
	if w := call(a, a.getShutdown, ctxFor(editorUser), "GET", ""); strings.TrimSpace(w.Body.String()) != "null" {
		t.Fatalf("get after cancel: %s", w.Body)
	}
	if w := call(a, a.cancelShutdown, ctxFor(adminUser), "DELETE", ""); w.Code != 404 {
		t.Fatalf("cancel without pending: %d", w.Code)
	}
	list, _ := a.Activity.List(context.Background(), 10)
	n := 0
	for _, e := range list {
		if e.Type == ActivityShutdown {
			n++
		}
	}
	if n != 2 {
		t.Fatalf("activity entries: %d", n)
	}
}

func TestShutdownWaitsForTasksAndUploads(t *testing.T) {
	allow := true
	p := &fakePower{supported: true}
	a := newShutdownAPI(t, &allow, p)

	tk := &task{info: taskJSON{Status: "running"}}
	a.tasks.tasks = append(a.tasks.tasks, tk)
	up := &uploadSession{userID: 9, touched: time.Now()}
	up.State = "uploading"
	a.uploads.byID["u1"] = up

	w := call(a, a.requestShutdown, ctxFor(adminUser), "POST", `{"afterTasks":true}`)
	if w.Code != http.StatusAccepted || !strings.Contains(w.Body.String(), `"startsAt":null`) {
		t.Fatalf("request: %d %s", w.Code, w.Body)
	}
	time.Sleep(50 * time.Millisecond)
	if s, _ := p.counts(); s != 0 {
		t.Fatal("scheduled while a task runs")
	}
	tk.mu.Lock()
	tk.info.Status = "done"
	tk.mu.Unlock()
	time.Sleep(50 * time.Millisecond)
	if s, _ := p.counts(); s != 0 {
		t.Fatal("scheduled while an upload received data recently")
	}
	up.mu.Lock()
	up.touched = time.Now().Add(-3 * time.Minute) // idle upload no longer blocks
	up.mu.Unlock()
	waitFor(t, func() bool { s, _ := p.counts(); return s == 1 })
	if st := a.shutdownPending(); st == nil || st.StartsAt == nil {
		t.Fatalf("pending: %+v", st)
	}
}

func TestShutdownCancelWhileWaiting(t *testing.T) {
	allow := true
	p := &fakePower{supported: true}
	a := newShutdownAPI(t, &allow, p)
	a.tasks.tasks = append(a.tasks.tasks, &task{info: taskJSON{Status: "queued"}})

	if w := call(a, a.requestShutdown, ctxFor(adminUser), "POST", `{"afterTasks":true}`); w.Code != 202 {
		t.Fatalf("request: %d", w.Code)
	}
	if w := call(a, a.cancelShutdown, ctxFor(roleAdmin), "DELETE", ""); w.Code != 204 {
		t.Fatalf("cancel: %d", w.Code)
	}
	a.tasks.tasks[0].mu.Lock()
	a.tasks.tasks[0].info.Status = "done"
	a.tasks.tasks[0].mu.Unlock()
	time.Sleep(50 * time.Millisecond)
	if s, c := p.counts(); s != 0 || c != 0 {
		t.Fatalf("no OS command expected after cancelling the wait: %d %d", s, c)
	}
}

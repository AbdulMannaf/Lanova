package api_test

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"lanova/desktop/internal/fsx"
)

type act struct {
	ID   string
	Type string
	Undo struct {
		Available bool
		Reason    string
	}
}

func activities(t *testing.T, c *client) []act {
	t.Helper()
	res := c.do("GET", "/api/activity/mine", nil)
	if res.Code != 200 {
		t.Fatalf("activity: %d %s", res.Code, res.Body.String())
	}
	var out []act
	json.Unmarshal(res.Body.Bytes(), &out)
	return out
}

func TestUndoRenameMoveTrashCopy(t *testing.T) {
	e := newEnv(t)
	c := e.login("alice", "pw-alice")
	a := filepath.Join(e.root, "docs", "a.txt")

	// rename → undo
	if res := c.do("PATCH", "/api/files/"+fsx.EncodeID(a), map[string]string{"name": "b.txt"}); res.Code != 200 {
		t.Fatal(res.Body.String())
	}
	l := activities(t, c)
	if l[0].Type != "rename" || !l[0].Undo.Available {
		t.Fatalf("rename entry: %+v", l[0])
	}
	if res := c.do("POST", "/api/activity/"+l[0].ID+"/undo", nil); res.Code != 204 {
		t.Fatalf("undo rename: %d %s", res.Code, res.Body.String())
	}
	if !exists(a) {
		t.Fatal("rename not undone")
	}
	if res := c.do("POST", "/api/activity/"+l[0].ID+"/undo", nil); res.Code != 409 {
		t.Fatal("undo twice must be refused")
	}

	// move → undo
	c.do("POST", "/api/folders", map[string]any{"name": "dst", "parentId": fsx.EncodeID(e.root)})
	if res := c.do("POST", "/api/files/move", map[string]any{"itemIds": []string{fsx.EncodeID(a)}, "destinationFolderId": fsx.EncodeID(filepath.Join(e.root, "dst"))}); res.Code != 204 {
		t.Fatal(res.Body.String())
	}
	mv := activities(t, c)[0]
	if mv.Type != "move" || !mv.Undo.Available {
		t.Fatalf("move entry: %+v", mv)
	}
	c.do("POST", "/api/activity/"+mv.ID+"/undo", nil)
	if !exists(a) {
		t.Fatal("move not undone")
	}

	// trash → undo (restore)
	c.do("POST", "/api/files/delete", map[string]any{"ids": []string{fsx.EncodeID(a)}})
	tr := activities(t, c)[0]
	if tr.Type != "trash" || !tr.Undo.Available {
		t.Fatalf("trash entry: %+v", tr)
	}
	if res := c.do("POST", "/api/activity/"+tr.ID+"/undo", nil); res.Code != 204 || !exists(a) {
		t.Fatalf("trash undo: %d", res.Code)
	}

	// copy → item changed since? (copy deleted outside Lanova) → missing
	c.do("POST", "/api/files/copy", map[string]any{"itemIds": []string{fsx.EncodeID(a)}, "destinationFolderId": fsx.EncodeID(filepath.Join(e.root, "dst"))})
	os.Remove(filepath.Join(e.root, "dst", "a.txt"))
	cp := activities(t, c)[0]
	if cp.Type != "copy" || cp.Undo.Available || cp.Undo.Reason != "missing" {
		t.Fatalf("copy entry: %+v", cp)
	}

	// downloads are never undoable
	c.req("GET", "/api/files/download?ids="+fsx.EncodeID(a), nil, "")
	if d := activities(t, c)[0]; d.Type != "download" || d.Undo.Available || d.Undo.Reason != "irreversible" {
		t.Fatalf("download entry: %+v", d)
	}
}

func exists(p string) bool { _, err := os.Stat(p); return err == nil }

// Root has every permission, but drives and system folders stay protected,
// also for direct API requests. Only non-existent names are used.
func TestProtectedLocationsViaAPI(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("windows paths")
	}
	e := newEnv(t)
	root := e.login("root", "root")
	sys := os.Getenv("SystemRoot")
	drive := filepath.VolumeName(sys) + `\`
	cases := []struct {
		method, path string
		body         any
	}{
		{"PATCH", "/api/files/" + fsx.EncodeID(drive), map[string]string{"name": "x"}},
		{"POST", "/api/files/delete", map[string]any{"ids": []string{fsx.EncodeID(filepath.Join(sys, "lanova-none.txt"))}, "permanent": true}},
		{"POST", "/api/folders", map[string]any{"name": "lanova-none", "parentId": fsx.EncodeID(sys)}},
		{"POST", "/api/files/move", map[string]any{"itemIds": []string{fsx.EncodeID(os.Getenv("USERPROFILE"))}, "destinationFolderId": fsx.EncodeID(e.root)}},
		{"POST", "/api/files/copy", map[string]any{"itemIds": []string{fsx.EncodeID(filepath.Join(e.root, "docs"))}, "destinationFolderId": fsx.EncodeID(sys)}},
	}
	for _, tc := range cases {
		res := root.do(tc.method, tc.path, tc.body)
		if res.Code != 403 || !strings.Contains(res.Body.String(), `"protected"`) {
			t.Errorf("%s %s: want 403 protected, got %d %s", tc.method, tc.path, res.Code, res.Body.String())
		}
	}
	if exists(filepath.Join(sys, "lanova-none")) {
		t.Fatal("folder was created inside the Windows folder")
	}
	// Listings mark protection so the UI can disable actions.
	list := items(t, root.do("GET", "/api/folders/root/children", nil))
	for _, it := range list {
		if it.Protected == "" {
			t.Errorf("drive %s not marked protected", it.Name)
		}
	}
}

func TestEventStreamShutdown(t *testing.T) {
	e := newEnv(t)
	c := e.login("alice", "pw-alice")
	done := make(chan *httptest.ResponseRecorder)
	go func() { done <- c.req("GET", "/api/events", nil, "") }()
	time.Sleep(200 * time.Millisecond)
	e.api.Shutdown()
	select {
	case res := <-done:
		body := res.Body.String()
		if res.Header().Get("Content-Type") != "text/event-stream" || !strings.Contains(body, "event: hello") || !strings.Contains(body, "event: shutdown") {
			t.Fatalf("stream: %q", body)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("event stream did not end on shutdown")
	}
}

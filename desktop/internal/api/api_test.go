package api_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"lanova/desktop/internal/activity"
	"lanova/desktop/internal/api"
	"lanova/desktop/internal/auth"
	"lanova/desktop/internal/db"
	"lanova/desktop/internal/files"
	"lanova/desktop/internal/fsx"
	"lanova/desktop/internal/server"
)

type env struct {
	t     *testing.T
	h     http.Handler
	api   *api.Handler
	auth  *auth.Service
	root  string // a folder the restricted user may access
	other string // a folder outside that scope
}

func newEnv(t *testing.T) *env {
	t.Helper()
	dir := t.TempDir()
	d, err := db.OpenSQLite(context.Background(), filepath.Join(dir, "lanova.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	as := auth.NewService(d)
	if err := as.Seed(context.Background()); err != nil {
		t.Fatal(err)
	}
	e := &env{t: t, auth: as, root: filepath.Join(dir, "shared"), other: filepath.Join(dir, "private")}
	for _, p := range []string{e.root, e.other, filepath.Join(e.root, "docs")} {
		if err := os.MkdirAll(p, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	os.WriteFile(filepath.Join(e.root, "docs", "a.txt"), []byte("hello"), 0o644)
	os.WriteFile(filepath.Join(e.other, "secret.txt"), []byte("secret"), 0o644)
	var m *server.Manager
	e.api = api.New(api.Deps{
		Status: func() server.Status { return m.Status() }, Auth: as, Activity: activity.New(d), DB: d,
		Trash: files.NewTrash(d, filepath.Join(dir, "appdata")), MaxUploadBytes: func() int64 { return 0 },
	})
	m = server.New(e.api)
	e.h = m.Handler()
	ctx := context.Background()
	if _, err := as.CreateUser(ctx, "alice", "Alice", "pw-alice", []string{"editor"}); err != nil {
		t.Fatal(err)
	}
	if err := as.AddScope(ctx, "alice", auth.Scope{Kind: "path", Path: e.root}); err != nil {
		t.Fatal(err)
	}
	if _, err := as.CreateUser(ctx, "victor", "Viewer", "pw-victor", []string{"viewer"}); err != nil {
		t.Fatal(err)
	}
	as.AddScope(ctx, "victor", auth.Scope{Kind: "path", Path: e.root})
	return e
}

type client struct {
	e      *env
	cookie *http.Cookie
	csrf   string
	ip     string
}

func (e *env) anon() *client { return &client{e: e, ip: "192.168.1.50"} }

func (e *env) login(user, pw string) *client {
	c := e.anon()
	res := c.do("POST", "/api/auth/login", map[string]string{"username": user, "password": pw})
	if res.Code != 200 {
		e.t.Fatalf("login %s: %d %s", user, res.Code, res.Body.String())
	}
	for _, ck := range res.Result().Cookies() {
		if ck.Name == api.CookieName {
			c.cookie = ck
			if !ck.HttpOnly || ck.SameSite != http.SameSiteStrictMode {
				e.t.Fatal("session cookie must be HttpOnly and SameSite=Strict")
			}
		}
	}
	var body struct{ CsrfToken string }
	json.Unmarshal(res.Body.Bytes(), &body)
	c.csrf = body.CsrfToken
	return c
}

func (c *client) req(method, path string, body io.Reader, ctype string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, body)
	r.RemoteAddr = c.ip + ":5555"
	r.Host = "192.168.1.5:8080"
	if ctype != "" {
		r.Header.Set("Content-Type", ctype)
	}
	if c.cookie != nil {
		r.AddCookie(c.cookie)
	}
	if c.csrf != "" {
		r.Header.Set("X-Lanova-CSRF", c.csrf)
	}
	w := httptest.NewRecorder()
	c.e.h.ServeHTTP(w, r)
	return w
}

func (c *client) do(method, path string, body any) *httptest.ResponseRecorder {
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	return c.req(method, path, rd, "application/json")
}

func items(t *testing.T, res *httptest.ResponseRecorder) []files.Item {
	t.Helper()
	if res.Code != 200 {
		t.Fatalf("status %d: %s", res.Code, res.Body.String())
	}
	var out []files.Item
	if err := json.Unmarshal(res.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func names(it []files.Item) string {
	var n []string
	for _, i := range it {
		n = append(n, i.Name)
	}
	return strings.Join(n, ",")
}

func TestAuthRequiredAndLogin(t *testing.T) {
	e := newEnv(t)
	if res := e.anon().do("GET", "/api/folders/root/children", nil); res.Code != 401 {
		t.Fatalf("want 401, got %d", res.Code)
	}
	if res := e.anon().do("POST", "/api/auth/login", map[string]string{"username": "root", "password": "nope"}); res.Code != 401 || !strings.Contains(res.Body.String(), "invalid_credentials") {
		t.Fatalf("bad login: %d %s", res.Code, res.Body.String())
	}
	c := e.login("root", "root") // default credentials work until changed
	if res := c.do("GET", "/api/auth/me", nil); res.Code != 200 || !strings.Contains(res.Body.String(), `"isRoot":true`) {
		t.Fatalf("me: %s", res.Body.String())
	}
	if res := c.do("POST", "/api/auth/logout", nil); res.Code != 204 {
		t.Fatalf("logout %d", res.Code)
	}
	if res := c.do("GET", "/api/auth/me", nil); res.Code != 401 {
		t.Fatal("session must be revoked after logout")
	}
}

func TestLoginLockout(t *testing.T) {
	e := newEnv(t)
	var last *httptest.ResponseRecorder
	for i := 0; i < 6; i++ {
		last = e.anon().do("POST", "/api/auth/login", map[string]string{"username": "alice", "password": "wrong"})
	}
	if last.Code != 429 || !strings.Contains(last.Body.String(), "locked") {
		t.Fatalf("want lockout, got %d %s", last.Code, last.Body.String())
	}
	// Even the right password is refused while locked.
	if res := e.anon().do("POST", "/api/auth/login", map[string]string{"username": "alice", "password": "pw-alice"}); res.Code != 429 {
		t.Fatalf("locked account accepted login: %d", res.Code)
	}
}

func TestCSRFRequired(t *testing.T) {
	e := newEnv(t)
	c := e.login("alice", "pw-alice")
	c.csrf = ""
	if res := c.do("POST", "/api/folders", map[string]any{"name": "x", "parentId": fsx.EncodeID(e.root)}); res.Code != 403 || !strings.Contains(res.Body.String(), "csrf") {
		t.Fatalf("want csrf 403, got %d %s", res.Code, res.Body.String())
	}
}

func TestScopeEnforcement(t *testing.T) {
	e := newEnv(t)
	c := e.login("alice", "pw-alice")
	roots := items(t, c.do("GET", "/api/folders/root/children", nil))
	if len(roots) != 1 || roots[0].Name != "shared" {
		t.Fatalf("restricted user must only see her folder, got %s", names(roots))
	}
	// Direct access to an outside folder or file by forged id.
	for _, p := range []string{e.other, filepath.Join(e.other, "secret.txt"), filepath.Dir(e.root)} {
		if res := c.do("GET", "/api/folders/"+fsx.EncodeID(p)+"/children", nil); res.Code != 403 {
			t.Fatalf("%s: want 403, got %d", p, res.Code)
		}
		if res := c.do("GET", "/api/files/"+fsx.EncodeID(p)+"/content", nil); res.Code != 403 {
			t.Fatalf("%s content: want 403, got %d", p, res.Code)
		}
	}
	// Non-canonical paths (traversal) are rejected as invalid ids.
	trav := fsx.EncodeID(e.root) // valid
	bad := "p" + strings.TrimPrefix(fsx.EncodeID(e.root+string(filepath.Separator)+".."+string(filepath.Separator)+"private"), "p")
	_ = trav
	if res := c.do("GET", "/api/folders/"+bad+"/children", nil); res.Code != 403 && res.Code != 400 {
		t.Fatalf("traversal id: got %d", res.Code)
	}
	// Moving a file out of the scope is refused.
	id := fsx.EncodeID(filepath.Join(e.root, "docs", "a.txt"))
	if res := c.do("POST", "/api/files/move", map[string]any{"itemIds": []string{id}, "destinationFolderId": fsx.EncodeID(e.other)}); res.Code != 403 {
		t.Fatalf("move outside scope: %d %s", res.Code, res.Body.String())
	}
	// Symlink inside the scope pointing outside is hidden and refused.
	link := filepath.Join(e.root, "escape")
	if err := os.Symlink(e.other, link); err == nil {
		list := items(t, c.do("GET", "/api/folders/"+fsx.EncodeID(e.root)+"/children", nil))
		if strings.Contains(names(list), "escape") {
			t.Fatal("link to outside folder must not be listed")
		}
		if res := c.do("GET", "/api/folders/"+fsx.EncodeID(link)+"/children", nil); res.Code != 403 {
			t.Fatalf("link outside scope: want 403, got %d", res.Code)
		}
	} else {
		t.Logf("symlink test skipped: %v", err)
	}
}

func TestPermissionsEnforced(t *testing.T) {
	e := newEnv(t)
	v := e.login("victor", "pw-victor") // viewer: read-only
	if res := v.do("POST", "/api/folders", map[string]any{"name": "x", "parentId": fsx.EncodeID(e.root)}); res.Code != 403 || !strings.Contains(res.Body.String(), "files.create") {
		t.Fatalf("viewer created a folder: %d %s", res.Code, res.Body.String())
	}
	if res := v.do("POST", "/api/files/delete", map[string]any{"ids": []string{fsx.EncodeID(filepath.Join(e.root, "docs"))}}); res.Code != 403 {
		t.Fatalf("viewer deleted: %d", res.Code)
	}
	if res := v.do("GET", "/api/files/"+fsx.EncodeID(filepath.Join(e.root, "docs", "a.txt"))+"/content", nil); res.Code != 200 || res.Body.String() != "hello" {
		t.Fatalf("viewer cannot read: %d", res.Code)
	}
}

func TestFileOperations(t *testing.T) {
	e := newEnv(t)
	c := e.login("alice", "pw-alice")
	rootID := fsx.EncodeID(e.root)

	// Create folder (Unicode name), rename it, conflict on existing name.
	res := c.do("POST", "/api/folders", map[string]any{"name": "रिपोर्ट 2026", "parentId": rootID})
	if res.Code != 201 {
		t.Fatalf("create: %d %s", res.Code, res.Body.String())
	}
	var folder files.Item
	json.Unmarshal(res.Body.Bytes(), &folder)
	if res := c.do("POST", "/api/folders", map[string]any{"name": "रिपोर्ट 2026", "parentId": rootID}); res.Code != 409 {
		t.Fatalf("duplicate folder: %d", res.Code)
	}
	if res := c.do("POST", "/api/folders", map[string]any{"name": "a/b", "parentId": rootID}); res.Code != 400 {
		t.Fatalf("invalid name accepted: %d", res.Code)
	}
	res = c.do("PATCH", "/api/files/"+folder.ID, map[string]string{"name": "Reports"})
	if res.Code != 200 {
		t.Fatalf("rename: %d %s", res.Code, res.Body.String())
	}
	json.Unmarshal(res.Body.Bytes(), &folder)

	// Upload (streamed multipart, folder upload keeps sub-paths).
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	mw.WriteField("parentId", folder.ID)
	fw, _ := mw.CreateFormFile("files", "sub/data.bin")
	fw.Write(bytes.Repeat([]byte("x"), 1<<20))
	mw.Close()
	if res := c.req("POST", "/api/files/upload", &buf, mw.FormDataContentType()); res.Code != 201 {
		t.Fatalf("upload: %d %s", res.Code, res.Body.String())
	}
	uploaded := filepath.Join(e.root, "Reports", "sub", "data.bin")
	if st, err := os.Stat(uploaded); err != nil || st.Size() != 1<<20 {
		t.Fatalf("uploaded file missing: %v", err)
	}

	// Range request (resumable download / video seeking).
	r := c.req("GET", "/api/files/"+fsx.EncodeID(uploaded)+"/content", nil, "")
	if r.Code != 200 {
		t.Fatalf("content %d", r.Code)
	}
	rr := httptest.NewRequest("GET", "/api/files/"+fsx.EncodeID(uploaded)+"/content", nil)
	rr.RemoteAddr, rr.Host = "192.168.1.50:1", "192.168.1.5:8080"
	rr.AddCookie(c.cookie)
	rr.Header.Set("Range", "bytes=10-19")
	w := httptest.NewRecorder()
	e.h.ServeHTTP(w, rr)
	if w.Code != 206 || w.Body.Len() != 10 {
		t.Fatalf("range: %d len %d", w.Code, w.Body.Len())
	}

	// Copy with conflict → 409, then keepBoth.
	docA := fsx.EncodeID(filepath.Join(e.root, "docs", "a.txt"))
	if res := c.do("POST", "/api/files/copy", map[string]any{"itemIds": []string{docA}, "destinationFolderId": folder.ID}); res.Code != 200 {
		t.Fatalf("copy: %d %s", res.Code, res.Body.String())
	}
	if res := c.do("POST", "/api/files/copy", map[string]any{"itemIds": []string{docA}, "destinationFolderId": folder.ID}); res.Code != 409 || !strings.Contains(res.Body.String(), "conflicts") {
		t.Fatalf("conflict: %d %s", res.Code, res.Body.String())
	}
	if res := c.do("POST", "/api/files/copy", map[string]any{"itemIds": []string{docA}, "destinationFolderId": folder.ID, "resolution": "keepBoth"}); res.Code != 200 {
		t.Fatalf("keepBoth: %d", res.Code)
	}
	if _, err := os.Stat(filepath.Join(e.root, "Reports", "a (2).txt")); err != nil {
		t.Fatal("keepBoth did not create a (2).txt")
	}
	// Moving a folder into itself is refused.
	if res := c.do("POST", "/api/files/move", map[string]any{"itemIds": []string{folder.ID}, "destinationFolderId": fsx.EncodeID(filepath.Join(e.root, "Reports", "sub"))}); res.Code != 400 {
		t.Fatalf("move into itself: %d", res.Code)
	}

	// Trash → listed → restore.
	if res := c.do("POST", "/api/files/delete", map[string]any{"ids": []string{folder.ID}}); res.Code != 204 {
		t.Fatalf("trash: %d %s", res.Code, res.Body.String())
	}
	if _, err := os.Stat(filepath.Join(e.root, "Reports")); !os.IsNotExist(err) {
		t.Fatal("trashed folder still in place")
	}
	tr := items(t, c.do("GET", "/api/trash", nil))
	if len(tr) != 1 || tr[0].Name != "Reports" {
		t.Fatalf("trash list: %s", names(tr))
	}
	if res := c.do("POST", "/api/trash/restore", map[string]any{"ids": []string{tr[0].ID}}); res.Code != 200 {
		t.Fatalf("restore: %d %s", res.Code, res.Body.String())
	}
	if _, err := os.Stat(uploaded); err != nil {
		t.Fatal("restore lost contents")
	}

	// Zip download of a folder streams an archive.
	z := c.req("GET", "/api/files/download?ids="+fsx.EncodeID(filepath.Join(e.root, "Reports")), nil, "")
	if z.Code != 200 || z.Header().Get("Content-Type") != "application/zip" || z.Body.Len() < 100 {
		t.Fatalf("zip: %d %s len %d", z.Code, z.Header().Get("Content-Type"), z.Body.Len())
	}

	// Search finds the uploaded file.
	found := items(t, c.do("GET", "/api/search?q=data&global=true", nil))
	if names(found) != "data.bin" {
		t.Fatalf("search: %s", names(found))
	}

	// Permanent delete: editors may not (only trash); the administrator may.
	if res := c.do("POST", "/api/files/delete", map[string]any{"ids": []string{fsx.EncodeID(uploaded)}, "permanent": true}); res.Code != 403 {
		t.Fatalf("editor permanently deleted: %d", res.Code)
	}
	admin := e.login("root", "root")
	if res := admin.do("POST", "/api/files/delete", map[string]any{"ids": []string{fsx.EncodeID(uploaded)}, "permanent": true}); res.Code != 204 {
		t.Fatalf("delete: %d %s", res.Code, res.Body.String())
	}
	if _, err := os.Stat(uploaded); !os.IsNotExist(err) {
		t.Fatal("file still exists after permanent delete")
	}
}

func TestActiveContentSandboxed(t *testing.T) {
	e := newEnv(t)
	p := filepath.Join(e.root, "evil.html")
	os.WriteFile(p, []byte("<script>alert(1)</script>"), 0o644)
	c := e.login("alice", "pw-alice")
	res := c.req("GET", "/api/files/"+fsx.EncodeID(p)+"/content", nil, "")
	if !strings.Contains(res.Header().Get("Content-Security-Policy"), "sandbox") {
		t.Fatalf("HTML must be served with a sandbox CSP, got %q", res.Header().Get("Content-Security-Policy"))
	}
}

// reqH sends a text body with extra headers.
func (c *client) reqH(method, path, body string, headers map[string]string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.RemoteAddr = c.ip + ":5555"
	r.Host = "192.168.1.5:8080"
	r.Header.Set("Content-Type", "text/plain")
	for k, v := range headers {
		r.Header.Set(k, v)
	}
	if c.cookie != nil {
		r.AddCookie(c.cookie)
	}
	if c.csrf != "" {
		r.Header.Set("X-Lanova-CSRF", c.csrf)
	}
	w := httptest.NewRecorder()
	c.e.h.ServeHTTP(w, r)
	return w
}

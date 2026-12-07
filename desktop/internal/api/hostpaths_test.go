package api_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"lanova/desktop/internal/fsx"
)

func TestHostPaths(t *testing.T) {
	e := newEnv(t)
	c := e.login("alice", "pw-alice")
	doc := filepath.Join(e.root, "docs", "a.txt")

	res := c.do("POST", "/api/files/paths", map[string]any{"ids": []string{fsx.EncodeID(doc), fsx.EncodeID(e.root)}})
	var out struct{ Paths []string }
	json.Unmarshal(res.Body.Bytes(), &out)
	if res.Code != 200 || len(out.Paths) != 2 || out.Paths[0] != doc || out.Paths[1] != e.root {
		t.Fatalf("paths: %d %s", res.Code, res.Body.String())
	}
	if r := c.do("POST", "/api/files/paths", map[string]any{"ids": []string{fsx.EncodeID(e.other)}}); r.Code != 403 {
		t.Fatalf("outside scope: %d", r.Code)
	}

	res = c.do("POST", "/api/files/resolve-path", map[string]string{"path": "  " + filepath.Join(e.root, "docs") + string(os.PathSeparator) + " "})
	var it struct{ ID, Type string }
	json.Unmarshal(res.Body.Bytes(), &it)
	if res.Code != 200 || it.ID != fsx.EncodeID(filepath.Join(e.root, "docs")) || it.Type != "folder" {
		t.Fatalf("resolve folder: %d %s", res.Code, res.Body.String())
	}
	for _, p := range []string{e.other, filepath.Join(e.root, "missing"), "docs"} {
		r := c.do("POST", "/api/files/resolve-path", map[string]string{"path": p})
		if want := map[bool]int{true: 400, false: 404}[p == "docs"]; r.Code != want {
			t.Fatalf("resolve %q: %d, want %d", p, r.Code, want)
		}
	}
}

package api_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"lanova/desktop/internal/files"
	"lanova/desktop/internal/fsx"
)

func TestFolderSummary(t *testing.T) {
	e := newEnv(t)
	c := e.login("alice", "pw-alice")
	dir := filepath.Join(e.root, "sum")
	os.MkdirAll(filepath.Join(dir, "a", "b"), 0o755)
	os.WriteFile(filepath.Join(dir, "x.txt"), make([]byte, 100), 0o644)
	os.WriteFile(filepath.Join(dir, "a", "y.bin"), make([]byte, 250), 0o644)
	os.WriteFile(filepath.Join(dir, "a", "b", ".hidden"), make([]byte, 5), 0o644)
	os.WriteFile(filepath.Join(dir, files.UploadStagingPrefix+"z"), make([]byte, 999), 0o644)

	res := c.do("GET", "/api/folders/"+fsx.EncodeID(dir)+"/summary", nil)
	var s files.FolderSummary
	json.Unmarshal(res.Body.Bytes(), &s)
	if res.Code != 200 || s.Files != 3 || s.Folders != 2 || s.Size != 355 || s.Partial {
		t.Fatalf("summary: %d %s", res.Code, res.Body.String())
	}
	if r := c.do("GET", "/api/folders/"+fsx.EncodeID(filepath.Join(dir, "x.txt"))+"/summary", nil); r.Code != 400 {
		t.Fatalf("file: %d", r.Code)
	}
	if r := c.do("GET", "/api/folders/root/summary", nil); r.Code != 400 {
		t.Fatalf("root: %d", r.Code)
	}
}

func TestFolderSizes(t *testing.T) {
	e := newEnv(t)
	c := e.login("alice", "pw-alice")
	dir := filepath.Join(e.root, "sizes")
	os.MkdirAll(filepath.Join(dir, "a", "b"), 0o755)
	os.WriteFile(filepath.Join(dir, "x.txt"), make([]byte, 100), 0o644)
	os.WriteFile(filepath.Join(dir, "a", "y.bin"), make([]byte, 250), 0o644)
	os.WriteFile(filepath.Join(dir, "a", "b", "z"), make([]byte, 5), 0o644)

	res := c.do("GET", "/api/folders/"+fsx.EncodeID(dir)+"/sizes", nil)
	var s struct {
		Size  int64
		Items []struct {
			ID, Name, Type string
			Size, Files    int64
		}
	}
	json.Unmarshal(res.Body.Bytes(), &s)
	if res.Code != 200 || s.Size != 355 || len(s.Items) != 2 {
		t.Fatalf("sizes: %d %s", res.Code, res.Body.String())
	}
	a := s.Items[0]
	if a.Name != "a" || a.Type != "folder" || a.Size != 255 || a.Files != 2 || a.ID != fsx.EncodeID(filepath.Join(dir, "a")) {
		t.Fatalf("first: %+v", a)
	}
	// A child folder can be opened with the id it was listed with.
	if r := c.do("GET", "/api/folders/"+a.ID+"/sizes", nil); r.Code != 200 {
		t.Fatalf("child: %d", r.Code)
	}
	if r := c.do("GET", "/api/folders/root/sizes", nil); r.Code != 400 {
		t.Fatalf("root: %d", r.Code)
	}
}

func TestFolderSizesCache(t *testing.T) {
	e := newEnv(t)
	c := e.login("alice", "pw-alice")
	dir := filepath.Join(e.root, "cached")
	os.MkdirAll(dir, 0o755)
	os.WriteFile(filepath.Join(dir, "x.txt"), make([]byte, 100), 0o644)
	url := "/api/folders/" + fsx.EncodeID(dir) + "/sizes"
	type res struct {
		Size       int64
		Cached     bool
		MeasuredAt string
	}
	get := func(u string) res {
		r := c.do("GET", u, nil)
		var s res
		json.Unmarshal(r.Body.Bytes(), &s)
		if r.Code != 200 || s.MeasuredAt == "" {
			t.Fatalf("%s: %d %s", u, r.Code, r.Body.String())
		}
		return s
	}
	if s := get(url + "?cached=true"); s.Cached || s.Size != 100 {
		t.Fatalf("first: %+v", s)
	}
	// Changed outside Lanova: the saved map is still returned, a fresh measurement sees the change.
	os.WriteFile(filepath.Join(dir, "y.txt"), make([]byte, 50), 0o644)
	if s := get(url + "?cached=true"); !s.Cached || s.Size != 100 {
		t.Fatalf("saved: %+v", s)
	}
	if s := get(url); s.Cached || s.Size != 150 {
		t.Fatalf("fresh: %+v", s)
	}
	// A change through the API clears the saved maps.
	if r := c.do("POST", "/api/folders", map[string]any{"name": "new", "parentId": fsx.EncodeID(dir)}); r.Code >= 300 {
		t.Fatalf("create: %d %s", r.Code, r.Body.String())
	}
	if s := get(url + "?cached=true"); s.Cached {
		t.Fatalf("after change: %+v", s)
	}
}

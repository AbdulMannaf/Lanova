package api_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"lanova/desktop/internal/fsx"
)

func TestDuplicateScanAPI(t *testing.T) {
	e := newEnv(t)
	c := e.login("alice", "pw-alice")
	for _, n := range []string{"b.txt", "c.txt"} {
		os.WriteFile(filepath.Join(e.root, n), []byte("hello"), 0o644) // like docs/a.txt
	}
	type result struct {
		Scan struct {
			ID, Status, FolderName string
			GroupCount             int
		}
		Groups []struct {
			Kind  string
			Items []struct {
				ID, Name, Location string
				Size               int64
				ExactSet, Width    *int
			}
		}
	}
	var started struct{ ID, Status string }

	if res := c.do("POST", "/api/duplicates/scans", map[string]string{"folderId": fsx.EncodeID(e.other), "mode": "exact"}); res.Code != 403 {
		t.Fatalf("outside scope: %d", res.Code)
	}
	if res := c.do("POST", "/api/duplicates/scans", map[string]string{"folderId": "root", "mode": "nope"}); res.Code != 400 {
		t.Fatalf("bad mode: %d", res.Code)
	}
	res := c.do("POST", "/api/duplicates/scans", map[string]string{"folderId": "root", "mode": "exact"})
	if res.Code != 202 {
		t.Fatalf("start: %d %s", res.Code, res.Body.String())
	}
	json.Unmarshal(res.Body.Bytes(), &started)
	get := func() (r result) {
		w := c.do("GET", "/api/duplicates/scans/"+started.ID, nil)
		if w.Code != 200 {
			t.Fatalf("get: %d", w.Code)
		}
		json.Unmarshal(w.Body.Bytes(), &r)
		return r
	}
	r := get()
	for i := 0; i < 300 && r.Scan.Status != "done"; i++ {
		time.Sleep(10 * time.Millisecond)
		r = get()
	}
	if len(r.Groups) != 1 || len(r.Groups[0].Items) != 3 || r.Groups[0].Kind != "exact" || r.Groups[0].Items[0].ExactSet == nil || r.Groups[0].Items[0].Width != nil {
		t.Fatalf("result = %+v", r)
	}

	// Changed and deleted files leave the result; a lone file is not a group.
	os.WriteFile(filepath.Join(e.root, "b.txt"), []byte("HELLO"), 0o644)
	os.Chtimes(filepath.Join(e.root, "b.txt"), time.Now(), time.Now().Add(time.Hour))
	if r = get(); len(r.Groups) != 1 || len(r.Groups[0].Items) != 2 {
		t.Fatalf("after change = %+v", r.Groups)
	}
	os.Remove(filepath.Join(e.root, "c.txt"))
	if r = get(); len(r.Groups) != 0 {
		t.Fatalf("after delete = %+v", r.Groups)
	}

	// Other users cannot see or control it; finished scans cannot be paused.
	v := e.login("victor", "pw-victor")
	if w := v.do("GET", "/api/duplicates/scans/"+started.ID, nil); w.Code != 404 {
		t.Fatalf("other user: %d", w.Code)
	}
	if w := c.do("POST", "/api/duplicates/scans/"+started.ID+"/pause", nil); w.Code != 409 || !strings.Contains(w.Body.String(), "invalid_state") {
		t.Fatalf("pause finished: %d %s", w.Code, w.Body.String())
	}
	if w := c.do("DELETE", "/api/duplicates/scans/"+started.ID, nil); w.Code != 204 {
		t.Fatalf("delete: %d", w.Code)
	}
	if w := c.do("GET", "/api/duplicates/scans", nil); strings.TrimSpace(w.Body.String()) != "[]" {
		t.Fatalf("list: %s", w.Body.String())
	}
}

func TestDuplicateScanSeveralFolders(t *testing.T) {
	e := newEnv(t)
	c := e.login("alice", "pw-alice")
	docs := filepath.Join(e.root, "docs")
	os.WriteFile(filepath.Join(docs, "a-copy.txt"), []byte("hello"), 0o644)
	// docs is inside root: chosen twice, its files must still count once.
	res := c.do("POST", "/api/duplicates/scans", map[string]any{"folderIds": []string{fsx.EncodeID(docs), fsx.EncodeID(e.root), fsx.EncodeID(docs)}, "mode": "exact"})
	var s struct {
		ID          string
		FolderIDs   []string
		FolderNames []string
		FolderName  string
	}
	json.Unmarshal(res.Body.Bytes(), &s)
	if res.Code != 202 || len(s.FolderIDs) != 3 || s.FolderNames[0] != "docs" || s.FolderName != "docs" {
		t.Fatalf("start: %d %s", res.Code, res.Body.String())
	}
	var r struct {
		Scan struct {
			Status     string
			FilesFound int
		}
		Groups []struct{ Items []struct{ Name string } }
	}
	for i := 0; i < 300; i++ {
		json.Unmarshal(c.do("GET", "/api/duplicates/scans/"+s.ID, nil).Body.Bytes(), &r)
		if r.Scan.Status == "done" {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if r.Scan.FilesFound != 2 || len(r.Groups) != 1 || len(r.Groups[0].Items) != 2 {
		t.Fatalf("result = %+v", r)
	}
	for _, body := range []map[string]any{{"folderIds": []string{}, "mode": "exact"}, {"folderIds": make([]string, 21), "mode": "exact"}, {"folderIds": []string{fsx.EncodeID(filepath.Join(docs, "a.txt"))}, "mode": "exact"}} {
		if res := c.do("POST", "/api/duplicates/scans", body); res.Code != 400 {
			t.Fatalf("%v: %d", body, res.Code)
		}
	}
}

func TestTrashedFileContent(t *testing.T) {
	e := newEnv(t)
	c := e.login("alice", "pw-alice")
	id := fsx.EncodeID(filepath.Join(e.root, "docs", "a.txt"))
	if res := c.do("POST", "/api/files/delete", map[string]any{"ids": []string{id}}); res.Code != 204 && res.Code != 200 {
		t.Fatalf("trash: %d %s", res.Code, res.Body.String())
	}
	var list []struct{ ID string }
	json.Unmarshal(c.do("GET", "/api/trash", nil).Body.Bytes(), &list)
	if len(list) != 1 {
		t.Fatalf("trash list = %+v", list)
	}
	res := c.do("GET", "/api/files/"+list[0].ID+"/content", nil)
	if res.Code != 200 || res.Body.String() != "hello" || !strings.HasPrefix(res.Header().Get("Content-Type"), "text/plain") {
		t.Fatalf("content: %d %q %s", res.Code, res.Body.String(), res.Header().Get("Content-Type"))
	}
	if !strings.Contains(res.Header().Get("Content-Disposition"), "a.txt") {
		t.Fatalf("name: %s", res.Header().Get("Content-Disposition"))
	}
	// Another user may not read it.
	v := e.login("victor", "pw-victor")
	if res := v.do("GET", "/api/files/"+list[0].ID+"/content", nil); res.Code != 404 {
		t.Fatalf("other user: %d", res.Code)
	}
}

func TestEmptyScanAPI(t *testing.T) {
	e := newEnv(t)
	c := e.login("alice", "pw-alice")
	for _, body := range []map[string]any{
		{"folderId": "root", "mode": "empty", "empty": []string{}},
		{"folderId": "root", "mode": "empty", "empty": []string{"files", "nope"}},
	} {
		if res := c.do("POST", "/api/duplicates/scans", body); res.Code != 400 {
			t.Fatalf("%v: %d", body, res.Code)
		}
	}
	if res := c.do("POST", "/api/duplicates/scans", map[string]any{"folderId": "root", "mode": "exact"}); !strings.Contains(res.Body.String(), `"empty":null`) {
		t.Fatalf("exact scan empty field: %s", res.Body.String())
	}
	dir := filepath.Join(e.root, "vacant")
	os.MkdirAll(filepath.Join(dir, "sub"), 0o755)
	res := c.do("POST", "/api/duplicates/scans", map[string]any{"folderId": "root", "mode": "empty"})
	if res.Code != 202 || !strings.Contains(res.Body.String(), `"empty":["files","folders"]`) {
		t.Fatalf("start: %d %s", res.Code, res.Body.String())
	}
	var started struct{ ID string }
	json.Unmarshal(res.Body.Bytes(), &started)
	type result struct {
		Scan   struct{ Status string }
		Groups []struct {
			Kind  string
			Items []struct{ Name string }
		}
	}
	get := func() (r result) {
		w := c.do("GET", "/api/duplicates/scans/"+started.ID, nil)
		json.Unmarshal(w.Body.Bytes(), &r)
		return r
	}
	r := get()
	for i := 0; i < 300 && r.Scan.Status != "done"; i++ {
		time.Sleep(10 * time.Millisecond)
		r = get()
	}
	found := false
	for _, g := range r.Groups {
		for _, it := range g.Items {
			found = found || (g.Kind == "emptyFolder" && it.Name == "vacant")
		}
	}
	if !found {
		t.Fatalf("vacant not found: %+v", r)
	}
	os.WriteFile(filepath.Join(dir, "sub", "f.txt"), []byte("x"), 0o644)
	for _, g := range get().Groups {
		for _, it := range g.Items {
			if it.Name == "vacant" {
				t.Fatal("folder with a file still listed")
			}
		}
	}
}

func TestLargeScanAPI(t *testing.T) {
	e := newEnv(t)
	c := e.login("alice", "pw-alice")
	for _, body := range []map[string]any{
		{"folderId": "root", "mode": "large"},
		{"folderId": "root", "mode": "large", "minSize": 1<<20 - 1},
		{"folderId": "root", "mode": "large", "minSize": 1<<40 + 1},
		{"folderId": "root", "mode": "large", "minSize": 1048576.5},
		{"folderId": "root", "mode": "large", "minSize": "1048576"},
	} {
		if res := c.do("POST", "/api/duplicates/scans", body); res.Code != 400 {
			t.Fatalf("%v: %d", body, res.Code)
		}
	}
	if res := c.do("POST", "/api/duplicates/scans", map[string]any{"folderId": "root", "mode": "exact", "minSize": 5}); res.Code != 202 || !strings.Contains(res.Body.String(), `"minSize":null`) {
		t.Fatalf("exact scan minSize: %d %s", res.Code, res.Body.String())
	}
	big := filepath.Join(e.root, "big.bin")
	os.WriteFile(big, make([]byte, 1<<20), 0o644)
	res := c.do("POST", "/api/duplicates/scans", map[string]any{"folderId": "root", "mode": "large", "minSize": 1 << 20})
	if res.Code != 202 || !strings.Contains(res.Body.String(), `"minSize":1048576`) {
		t.Fatalf("start: %d %s", res.Code, res.Body.String())
	}
	var started struct{ ID string }
	json.Unmarshal(res.Body.Bytes(), &started)
	type result struct {
		Scan   struct{ Status string }
		Groups []struct {
			ID, Kind string
			Items    []struct{ Name string }
		}
	}
	get := func() (r result) {
		w := c.do("GET", "/api/duplicates/scans/"+started.ID, nil)
		json.Unmarshal(w.Body.Bytes(), &r)
		return r
	}
	r := get()
	for i := 0; i < 300 && r.Scan.Status != "done"; i++ {
		time.Sleep(10 * time.Millisecond)
		r = get()
	}
	if len(r.Groups) != 1 || r.Groups[0].ID != "large" || r.Groups[0].Kind != "largeFile" || len(r.Groups[0].Items) != 1 || r.Groups[0].Items[0].Name != "big.bin" {
		t.Fatalf("result: %+v", r)
	}
	// A changed file is left out, and the group with it.
	os.Chtimes(big, time.Now(), time.Now().Add(time.Hour))
	if g := get().Groups; len(g) != 0 {
		t.Fatalf("changed file still listed: %+v", g)
	}
}

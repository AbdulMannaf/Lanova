package api_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"lanova/desktop/internal/fsx"
)

func TestCopyIntoOwnFolderAndRename(t *testing.T) {
	e := newEnv(t)
	c := e.login("alice", "pw-alice")
	id := func(p ...string) string { return fsx.EncodeID(filepath.Join(append([]string{e.root}, p...)...)) }
	os.WriteFile(filepath.Join(e.root, "b.txt"), []byte("b"), 0o644)

	// Copy of a folder into its own parent: a self-conflict, nothing changes.
	res := c.do("POST", "/api/files/copy", map[string]any{"itemIds": []string{id("docs")}, "destinationFolderId": id()})
	if res.Code != 409 || !strings.Contains(res.Body.String(), `"self":true`) || !strings.Contains(res.Body.String(), `"existingId":"`+id("docs")+`"`) {
		t.Fatalf("self copy: %d %s", res.Code, res.Body.String())
	}
	var v struct {
		OK        bool
		Conflicts []struct{ Self bool }
	}
	json.Unmarshal(c.do("POST", "/api/files/validate-move", map[string]any{"itemIds": []string{id("docs")}, "destinationFolderId": id(), "mode": "copy"}).Body.Bytes(), &v)
	if v.OK || len(v.Conflicts) != 1 || !v.Conflicts[0].Self {
		t.Fatalf("validate copy = %+v", v)
	}
	// Moving into its own folder stays a no-op.
	if res := c.do("POST", "/api/files/move", map[string]any{"itemIds": []string{id("docs")}, "destinationFolderId": id()}); res.Code != 204 {
		t.Fatalf("self move: %d %s", res.Code, res.Body.String())
	}
	if res := c.do("POST", "/api/files/copy", map[string]any{"itemIds": []string{id("docs")}, "destinationFolderId": id(), "resolution": "replace"}); res.Code != 400 || !strings.Contains(res.Body.String(), "invalid_move") {
		t.Fatalf("self replace: %d %s", res.Code, res.Body.String())
	}
	if res := c.do("POST", "/api/files/copy", map[string]any{"itemIds": []string{id("docs")}, "destinationFolderId": id(), "resolution": "keepBoth"}); res.Code != 200 {
		t.Fatalf("keepBoth: %d %s", res.Code, res.Body.String())
	}
	if _, err := os.Stat(filepath.Join(e.root, "docs (2)", "a.txt")); err != nil {
		t.Fatal("keepBoth copy missing")
	}
	// Rename to a chosen name.
	res = c.do("POST", "/api/files/copy", map[string]any{"itemIds": []string{id("docs")}, "destinationFolderId": id(), "resolution": "rename", "names": map[string]string{id("docs"): "Docs copy"}})
	if res.Code != 200 || !strings.Contains(res.Body.String(), "Docs copy") {
		t.Fatalf("rename copy: %d %s", res.Code, res.Body.String())
	}
	// Chosen name taken: 409 listing it, nothing changes.
	res = c.do("POST", "/api/files/copy", map[string]any{"itemIds": []string{id("docs"), id("b.txt")}, "destinationFolderId": id(), "resolution": "rename", "names": map[string]string{id("docs"): "b.txt", id("b.txt"): "c.txt"}})
	if res.Code != 409 || !strings.Contains(res.Body.String(), `"name":"b.txt"`) {
		t.Fatalf("taken name: %d %s", res.Code, res.Body.String())
	}
	if _, err := os.Stat(filepath.Join(e.root, "c.txt")); err == nil {
		t.Fatal("conflict must not change anything")
	}
	// Conflict without a chosen name stays a conflict.
	if res := c.do("POST", "/api/files/copy", map[string]any{"itemIds": []string{id("b.txt")}, "destinationFolderId": id(), "resolution": "rename"}); res.Code != 409 {
		t.Fatalf("rename without names: %d %s", res.Code, res.Body.String())
	}
	if res := c.do("POST", "/api/files/copy", map[string]any{"itemIds": []string{id("docs")}, "destinationFolderId": id(), "resolution": "rename", "names": map[string]string{id("docs"): "bad/name"}}); res.Code != 400 || !strings.Contains(res.Body.String(), "invalid_name") {
		t.Fatalf("invalid name: %d %s", res.Code, res.Body.String())
	}
	// Move into the same folder with a name is a rename.
	if res := c.do("POST", "/api/files/move", map[string]any{"itemIds": []string{id("b.txt")}, "destinationFolderId": id(), "resolution": "rename", "names": map[string]string{id("b.txt"): "renamed.txt"}}); res.Code != 204 {
		t.Fatalf("move rename: %d %s", res.Code, res.Body.String())
	}
	if _, err := os.Stat(filepath.Join(e.root, "renamed.txt")); err != nil {
		t.Fatal("move rename missing")
	}
}

func TestTaskRenameAndExtractName(t *testing.T) {
	e := newEnv(t)
	c := e.login("alice", "pw-alice")
	id := func(p ...string) string { return fsx.EncodeID(filepath.Join(append([]string{e.root}, p...)...)) }
	os.MkdirAll(filepath.Join(e.root, "dest"), 0o755)
	os.WriteFile(filepath.Join(e.root, "dest", "a.txt"), []byte("old"), 0o644)

	r := startTask(t, c, map[string]any{"type": "move", "itemIds": []string{id("docs", "a.txt")}, "destinationFolderId": id("dest"), "resolution": "rename", "names": map[string]string{id("docs", "a.txt"): "a moved.txt"}})
	if r.Status != "done" || len(r.ResultIDs) != 1 || r.ResultIDs[0] != id("dest", "a moved.txt") {
		t.Fatalf("rename task = %+v", r)
	}
	if res := c.do("POST", "/api/tasks", map[string]any{"type": "copy", "itemIds": []string{id("dest", "a.txt")}, "destinationFolderId": id("docs"), "resolution": "rename", "names": map[string]string{id("dest", "a.txt"): "x:y?"}}); res.Code != 400 {
		t.Fatalf("task invalid name: %d %s", res.Code, res.Body.String())
	}

	os.WriteFile(filepath.Join(e.root, "z.zip"), zipOf(t, map[string]string{"in.txt": "hi"}), 0o644)
	if res := c.do("POST", "/api/tasks", map[string]any{"type": "extract", "itemId": id("z.zip"), "name": "dest"}); res.Code != 409 || !strings.Contains(res.Body.String(), `"existingId":"`+id("dest")+`"`) {
		t.Fatalf("extract taken: %d %s", res.Code, res.Body.String())
	}
	if res := c.do("POST", "/api/tasks", map[string]any{"type": "extract", "itemId": id("z.zip"), "name": "a/b"}); res.Code != 400 {
		t.Fatalf("extract invalid: %d %s", res.Code, res.Body.String())
	}
	r = startTask(t, c, map[string]any{"type": "extract", "itemId": id("z.zip"), "name": "Unpacked"})
	if r.Status != "done" {
		t.Fatalf("extract = %+v", r)
	}
	if _, err := os.Stat(filepath.Join(e.root, "Unpacked", "in.txt")); err != nil {
		t.Fatal("extract name not used")
	}
}

func TestRevealAndTrashLocations(t *testing.T) {
	e := newEnv(t)
	c := e.login("alice", "pw-alice")
	docs := fsx.EncodeID(filepath.Join(e.root, "docs"))
	if res := c.do("POST", "/api/files/"+docs+"/reveal", nil); res.Code != 403 || !strings.Contains(res.Body.String(), "not_host") {
		t.Fatalf("reveal from LAN: %d %s", res.Code, res.Body.String())
	}
	if !strings.Contains(c.do("GET", "/api/server", nil).Body.String(), `"canReveal":false`) {
		t.Fatal("canReveal must be false for a LAN client")
	}
	var loc struct{ Paths []string }
	json.Unmarshal(c.do("GET", "/api/trash/locations", nil).Body.Bytes(), &loc)
	if loc.Paths == nil {
		t.Fatal("paths must be a list")
	}
	if res := c.do("POST", "/api/files/delete", map[string]any{"ids": []string{fsx.EncodeID(filepath.Join(e.root, "docs", "a.txt"))}}); res.Code >= 300 {
		t.Fatalf("trash: %d %s", res.Code, res.Body.String())
	}
	json.Unmarshal(c.do("GET", "/api/trash/locations", nil).Body.Bytes(), &loc)
	if len(loc.Paths) != 1 {
		t.Fatalf("locations = %v", loc.Paths)
	}
}

func TestPerItemChoicesAndMerge(t *testing.T) {
	e := newEnv(t)
	c := e.login("alice", "pw-alice")
	p := func(x ...string) string { return filepath.Join(append([]string{e.root}, x...)...) }
	id := func(x ...string) string { return fsx.EncodeID(p(x...)) }
	write := func(text string, x ...string) {
		os.MkdirAll(filepath.Dir(p(x...)), 0o755)
		os.WriteFile(p(x...), []byte(text), 0o644)
	}
	read := func(x ...string) string { b, _ := os.ReadFile(p(x...)); return string(b) }
	// src/Photos merges into dst/Photos; src/a.txt replaces dst/a.txt; src/b.txt is renamed.
	write("new-1", "src", "Photos", "1.jpg")
	write("new-2", "src", "Photos", "2.jpg")
	write("new-3", "src", "Photos", "3.jpg")
	write("new-4", "src", "Photos", "sub", "4.jpg")
	write("only-src", "src", "Photos", "sub", "5.jpg")
	write("old-1", "dst", "Photos", "1.jpg")
	write("old-2", "dst", "Photos", "2.jpg")
	write("old-3", "dst", "Photos", "3.jpg")
	write("old-4", "dst", "Photos", "sub", "4.jpg")
	write("new-a", "src", "a.txt")
	write("old-a", "dst", "a.txt")
	write("new-b", "src", "b.txt")
	write("old-b", "dst", "b.txt")

	// An unanswered clash is still a conflict: nothing changes.
	body := map[string]any{"itemIds": []string{id("src", "Photos"), id("src", "a.txt"), id("src", "b.txt")}, "destinationFolderId": id("dst"),
		"items": map[string]any{id("src", "Photos"): map[string]any{"action": "merge"}}}
	if res := c.do("POST", "/api/files/move", body); res.Code != 409 {
		t.Fatalf("unanswered: %d %s", res.Code, res.Body.String())
	}
	body["items"] = map[string]any{
		id("src", "Photos"): map[string]any{"action": "merge", "files": map[string]any{
			"1.jpg": map[string]any{"action": "replace"}, "2.jpg": map[string]any{"action": "skip"},
			"3.jpg": map[string]any{"action": "rename", "name": "3 copy.jpg"},
		}},
		id("src", "a.txt"): map[string]any{"action": "replace"},
		id("src", "b.txt"): map[string]any{"action": "rename", "name": "b2.txt"},
	}
	if res := c.do("POST", "/api/files/move", body); res.Code != 204 {
		t.Fatalf("move: %d %s", res.Code, res.Body.String())
	}
	for _, chk := range []struct{ got, want string }{
		{read("dst", "Photos", "1.jpg"), "new-1"}, {read("dst", "Photos", "2.jpg"), "old-2"}, {read("src", "Photos", "2.jpg"), "new-2"},
		{read("dst", "Photos", "3.jpg"), "old-3"}, {read("dst", "Photos", "3 copy.jpg"), "new-3"},
		{read("dst", "Photos", "sub", "4.jpg"), "old-4"}, {read("dst", "Photos", "sub", "4 (2).jpg"), "new-4"}, {read("dst", "Photos", "sub", "5.jpg"), "only-src"},
		{read("dst", "a.txt"), "new-a"}, {read("dst", "b.txt"), "old-b"}, {read("dst", "b2.txt"), "new-b"},
	} {
		if chk.got != chk.want {
			t.Errorf("got %q, want %q", chk.got, chk.want)
		}
	}
	// The skipped file keeps its folder; the merged sub folder is gone from the source.
	if _, err := os.Stat(p("src", "Photos", "sub")); !os.IsNotExist(err) {
		t.Error("emptied source folder left behind")
	}
	if res := c.do("GET", "/api/trash", nil); !strings.Contains(res.Body.String(), "1.jpg") || !strings.Contains(res.Body.String(), "a.txt") {
		t.Errorf("replaced files not in Trash: %s", res.Body.String())
	}
	// Merging a file is refused.
	write("x", "src", "f")
	write("y", "dst", "f")
	if res := c.do("POST", "/api/files/copy", map[string]any{"itemIds": []string{id("src", "f")}, "destinationFolderId": id("dst"), "items": map[string]any{id("src", "f"): map[string]any{"action": "merge"}}}); res.Code != 400 {
		t.Fatalf("merge a file: %d %s", res.Code, res.Body.String())
	}
}

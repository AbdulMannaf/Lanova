package api_test

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"lanova/desktop/internal/files"
	"lanova/desktop/internal/fsx"
)

type taskResult struct {
	ID, Type, Status, Name, Unit string
	Processed, Total             int64
	Error, ErrorCode             *string
	ResultIDs                    []string
}

func startTask(t *testing.T, c *client, body map[string]any) taskResult {
	t.Helper()
	res := c.do("POST", "/api/tasks", body)
	if res.Code != 202 {
		t.Fatalf("start %v: %d %s", body, res.Code, res.Body.String())
	}
	var r taskResult
	json.Unmarshal(res.Body.Bytes(), &r)
	for i := 0; i < 500 && (r.Status == "queued" || r.Status == "running"); i++ {
		time.Sleep(10 * time.Millisecond)
		json.Unmarshal(c.do("GET", "/api/tasks/"+r.ID, nil).Body.Bytes(), &r)
	}
	return r
}

func TestTasksMoveCopyTrashDelete(t *testing.T) {
	e := newEnv(t)
	c := e.login("alice", "pw-alice")
	big := bytes.Repeat([]byte("x"), 3<<20)
	os.WriteFile(filepath.Join(e.root, "big.bin"), big, 0o644)
	os.MkdirAll(filepath.Join(e.root, "dest"), 0o755)
	id := func(p ...string) string { return fsx.EncodeID(filepath.Join(append([]string{e.root}, p...)...)) }

	r := startTask(t, c, map[string]any{"type": "copy", "itemIds": []string{id("big.bin"), id("docs")}, "destinationFolderId": id("dest")})
	if r.Status != "done" || r.Unit != "bytes" || r.Total != int64(len(big))+5 || r.Processed != r.Total || len(r.ResultIDs) != 2 {
		t.Fatalf("copy = %+v", r)
	}
	// Same again: conflict, nothing changes.
	r = startTask(t, c, map[string]any{"type": "copy", "itemIds": []string{id("big.bin")}, "destinationFolderId": id("dest")})
	if r.Status != "error" || r.ErrorCode == nil || *r.ErrorCode != "conflict" {
		t.Fatalf("conflict = %+v", r)
	}
	r = startTask(t, c, map[string]any{"type": "move", "itemIds": []string{id("big.bin")}, "destinationFolderId": id("dest"), "resolution": "keepBoth"})
	if r.Status != "done" {
		t.Fatalf("move = %+v", r)
	}
	if _, err := os.Stat(filepath.Join(e.root, "dest", "big (2).bin")); err != nil {
		t.Fatal("keepBoth target missing")
	}
	r = startTask(t, c, map[string]any{"type": "trash", "ids": []string{id("dest", "big.bin"), id("dest", "docs")}})
	if r.Status != "done" || r.Unit != "items" || r.Total != 2 || r.Processed != 2 {
		t.Fatalf("trash = %+v", r)
	}
	var trash []struct{ ID string }
	json.Unmarshal(c.do("GET", "/api/trash", nil).Body.Bytes(), &trash)
	if len(trash) != 2 {
		t.Fatalf("trash list = %v", trash)
	}
	// Viewers may not delete; other users can't see the task.
	v := e.login("victor", "pw-victor")
	if res := v.do("POST", "/api/tasks", map[string]any{"type": "trash", "ids": []string{id("dest")}}); res.Code != 403 {
		t.Fatalf("viewer trash: %d", res.Code)
	}
	if res := v.do("GET", "/api/tasks/"+r.ID, nil); res.Code != 404 {
		t.Fatalf("other user's task: %d", res.Code)
	}
	if res := c.do("POST", "/api/tasks/"+r.ID+"/cancel", nil); res.Code != 409 {
		t.Fatalf("cancel finished: %d", res.Code)
	}
	if res := c.do("POST", "/api/tasks", map[string]any{"type": "nope"}); res.Code != 400 {
		t.Fatalf("unknown type: %d", res.Code)
	}
	// Protected location: refused before starting.
	if res := c.do("POST", "/api/tasks", map[string]any{"type": "trash", "ids": []string{fsx.EncodeID(e.root)}}); res.Code != 403 {
		t.Fatalf("top-level location: %d", res.Code)
	}
}

func TestTaskCancelRemovesPartialFile(t *testing.T) {
	src := filepath.Join(t.TempDir(), "big.bin")
	os.WriteFile(src, bytes.Repeat([]byte("y"), 5<<20), 0o644)
	dst := filepath.Join(t.TempDir(), "copy.bin")
	n := 0
	pr := &files.Progress{Add: func(int64) { n++ }, Check: func() error {
		if n >= 2 {
			return os.ErrDeadlineExceeded
		}
		return nil
	}}
	if err := files.CopyP(src, dst, pr); err == nil {
		t.Fatal("copy was not stopped")
	}
	entries, _ := os.ReadDir(filepath.Dir(dst))
	if len(entries) != 0 {
		t.Fatalf("leftovers: %v", entries)
	}
}

func TestTaskEmptyTrash(t *testing.T) {
	e := newEnv(t)
	c := e.login("root", "root")
	for _, n := range []string{"a", "b", "c"} {
		p := filepath.Join(e.root, n+".txt")
		os.WriteFile(p, []byte(n), 0o644)
		c.do("POST", "/api/files/delete", map[string]any{"ids": []string{fsx.EncodeID(p)}})
	}
	r := startTask(t, c, map[string]any{"type": "emptyTrash"})
	if r.Status != "done" || r.Total != 3 || r.Processed != 3 {
		t.Fatalf("empty = %+v", r)
	}
	if body := strings.TrimSpace(c.do("GET", "/api/trash", nil).Body.String()); body != "[]" {
		t.Fatalf("trash = %s", body)
	}
}

func zipOf(t *testing.T, entries map[string]string) []byte {
	var b bytes.Buffer
	zw := zip.NewWriter(&b)
	for name, body := range entries {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		w.Write([]byte(body))
	}
	zw.Close()
	return b.Bytes()
}

func TestTasksCompressAndExtract(t *testing.T) {
	e := newEnv(t)
	c := e.login("alice", "pw-alice")
	id := func(p ...string) string { return fsx.EncodeID(filepath.Join(append([]string{e.root}, p...)...)) }
	os.WriteFile(filepath.Join(e.root, "docs", "b.txt"), []byte("second"), 0o644)

	r := startTask(t, c, map[string]any{"type": "compress", "itemIds": []string{id("docs")}, "name": "Backup"})
	if r.Status != "done" || r.Name != "Backup.zip" || len(r.ResultIDs) != 1 {
		t.Fatalf("compress = %+v", r)
	}
	zr, err := zip.OpenReader(filepath.Join(e.root, "Backup.zip"))
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, f := range zr.File {
		names = append(names, f.Name)
	}
	zr.Close()
	if strings.Join(names, ",") != "docs/,docs/a.txt,docs/b.txt" {
		t.Fatalf("zip entries = %v", names)
	}

	r = startTask(t, c, map[string]any{"type": "extract", "itemId": id("Backup.zip")})
	if r.Status != "done" || r.Total != 11 {
		t.Fatalf("extract = %+v", r)
	}
	if b, _ := os.ReadFile(filepath.Join(e.root, "Backup", "docs", "b.txt")); string(b) != "second" {
		t.Fatalf("extracted content = %q", b)
	}
	// Again: a new unique folder.
	if r = startTask(t, c, map[string]any{"type": "extract", "itemId": id("Backup.zip")}); r.Status != "done" {
		t.Fatalf("second extract = %+v", r)
	}
	if _, err := os.Stat(filepath.Join(e.root, "Backup (2)", "docs", "a.txt")); err != nil {
		t.Fatal("second extract folder missing")
	}

	// Zip-slip: refused, nothing written outside or inside.
	os.WriteFile(filepath.Join(e.root, "evil.zip"), zipOf(t, map[string]string{"ok.txt": "1", "../../escaped.txt": "x"}), 0o644)
	r = startTask(t, c, map[string]any{"type": "extract", "itemId": id("evil.zip")})
	if r.Status != "error" || *r.ErrorCode != "bad_archive" {
		t.Fatalf("zip-slip = %+v", r)
	}
	if _, err := os.Stat(filepath.Join(e.root, "evil")); err == nil {
		t.Fatal("partial folder left behind")
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(e.root), "escaped.txt")); err == nil {
		t.Fatal("file escaped the target")
	}

	// tar.gz with a link and an absolute path.
	var tb bytes.Buffer
	gz := gzip.NewWriter(&tb)
	tw := tar.NewWriter(gz)
	tw.WriteHeader(&tar.Header{Name: "dir/", Typeflag: tar.TypeDir, Mode: 0o755})
	tw.WriteHeader(&tar.Header{Name: "dir/f.txt", Typeflag: tar.TypeReg, Size: 3, Mode: 0o644})
	tw.Write([]byte("abc"))
	tw.WriteHeader(&tar.Header{Name: "dir/link", Typeflag: tar.TypeSymlink, Linkname: "/etc/passwd"})
	tw.Close()
	gz.Close()
	os.WriteFile(filepath.Join(e.root, "pack.tar.gz"), tb.Bytes(), 0o644)
	if r = startTask(t, c, map[string]any{"type": "extract", "itemId": id("pack.tar.gz")}); r.Status != "done" {
		t.Fatalf("tgz = %+v", r)
	}
	if b, _ := os.ReadFile(filepath.Join(e.root, "pack", "dir", "f.txt")); string(b) != "abc" {
		t.Fatalf("tgz content = %q", b)
	}
	if _, err := os.Lstat(filepath.Join(e.root, "pack", "dir", "link")); err == nil {
		t.Fatal("link extracted")
	}

	// Not enough space.
	old := files.FreeSpace
	files.FreeSpace = func(string) (uint64, bool) { return 1, true }
	r = startTask(t, c, map[string]any{"type": "extract", "itemId": id("Backup.zip")})
	files.FreeSpace = old
	if r.Status != "error" || *r.ErrorCode != "no_space" {
		t.Fatalf("no_space = %+v", r)
	}
	if res := c.do("POST", "/api/tasks", map[string]any{"type": "extract", "itemId": id("docs", "a.txt")}); res.Code != 400 {
		t.Fatalf("not an archive: %d", res.Code)
	}
}

func TestCompressFormatsAndArchiveListing(t *testing.T) {
	e := newEnv(t)
	c := e.login("alice", "pw-alice")
	id := func(p ...string) string { return fsx.EncodeID(filepath.Join(append([]string{e.root}, p...)...)) }
	os.WriteFile(filepath.Join(e.root, "docs", "b.txt"), []byte("second"), 0o644)

	for _, f := range []struct{ format, name string }{{"tar", "Pack.tar"}, {"tgz", "Pack.tar.gz"}, {"zip", "Pack.zip"}} {
		r := startTask(t, c, map[string]any{"type": "compress", "itemIds": []string{id("docs")}, "name": "Pack", "format": f.format})
		if r.Status != "done" || r.Name != f.name {
			t.Fatalf("compress %s = %+v", f.format, r)
		}
		res := c.do("GET", "/api/files/"+id(f.name)+"/archive", nil)
		if res.Code != 200 {
			t.Fatalf("list %s: %d %s", f.name, res.Code, res.Body.String())
		}
		var l files.ArchiveListing
		json.Unmarshal(res.Body.Bytes(), &l)
		var paths []string
		for _, en := range l.Entries {
			paths = append(paths, en.Type+":"+en.Path)
		}
		if strings.Join(paths, ",") != "folder:docs,file:docs/a.txt,file:docs/b.txt" || l.Files != 2 || l.Folders != 1 || l.Size != 11 || l.Truncated {
			t.Fatalf("listing %s = %+v", f.name, l)
		}
		// Round trip: extracting gives the same files.
		if r := startTask(t, c, map[string]any{"type": "extract", "itemId": id(f.name)}); r.Status != "done" {
			t.Fatalf("extract %s = %+v", f.name, r)
		}
	}
	if b, _ := os.ReadFile(filepath.Join(e.root, "Pack", "docs", "b.txt")); string(b) != "second" {
		t.Fatalf("tar content = %q", b)
	}
	if r := c.do("GET", "/api/files/"+id("Pack.zip")+"/archive?limit=1", nil); !strings.Contains(r.Body.String(), `"truncated":true`) {
		t.Fatalf("limit: %s", r.Body.String())
	}
	if r := c.do("GET", "/api/files/"+id("docs", "a.txt")+"/archive", nil); r.Code != 400 {
		t.Fatalf("not an archive: %d", r.Code)
	}
	if r := c.do("POST", "/api/tasks", map[string]any{"type": "compress", "itemIds": []string{id("docs")}, "name": "x", "format": "rar"}); r.Code != 400 {
		t.Fatalf("bad format: %d", r.Code)
	}
}

// Compression levels: "store" keeps files uncompressed, "max" makes the smallest archive,
// and an unknown level is refused.
func TestCompressLevels(t *testing.T) {
	e := newEnv(t)
	c := e.login("alice", "pw-alice")
	id := func(p ...string) string { return fsx.EncodeID(filepath.Join(append([]string{e.root}, p...)...)) }
	os.WriteFile(filepath.Join(e.root, "docs", "big.txt"), bytes.Repeat([]byte("lanova compresses text well. "), 4000), 0o644)

	size := func(name string) int64 {
		info, err := os.Stat(filepath.Join(e.root, name))
		if err != nil {
			t.Fatal(err)
		}
		return info.Size()
	}
	sizes := map[string]int64{}
	for _, f := range []string{"zip", "tgz"} {
		for _, lv := range []string{"store", "fast", "max"} {
			r := startTask(t, c, map[string]any{"type": "compress", "itemIds": []string{id("docs")}, "name": f + "-" + lv, "format": f, "level": lv})
			if r.Status != "done" {
				t.Fatalf("compress %s %s = %+v", f, lv, r)
			}
			sizes[f+"-"+lv] = size(r.Name)
		}
		if !(sizes[f+"-store"] > sizes[f+"-fast"] && sizes[f+"-fast"] >= sizes[f+"-max"]) {
			t.Fatalf("%s sizes = %v", f, sizes)
		}
	}
	zr, err := zip.OpenReader(filepath.Join(e.root, "zip-store.zip"))
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range zr.File {
		if !strings.HasSuffix(f.Name, "/") && f.Method != zip.Store {
			t.Fatalf("%s stored with method %d", f.Name, f.Method)
		}
	}
	zr.Close()
	if r := startTask(t, c, map[string]any{"type": "extract", "itemId": id("zip-store.zip")}); r.Status != "done" {
		t.Fatalf("extract stored zip = %+v", r)
	}
	if r := c.do("POST", "/api/tasks", map[string]any{"type": "compress", "itemIds": []string{id("docs")}, "name": "x", "level": "ultra"}); r.Code != 400 {
		t.Fatalf("bad level: %d", r.Code)
	}
}

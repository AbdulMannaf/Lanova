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

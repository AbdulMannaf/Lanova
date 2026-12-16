package files

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestSizes(t *testing.T) {
	dir := t.TempDir()
	write := func(rel string, n int) {
		p := filepath.Join(dir, rel)
		_ = os.MkdirAll(filepath.Dir(p), 0o755)
		if err := os.WriteFile(p, make([]byte, n), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("big/a/1.bin", 3000)
	write("big/2.bin", 1000)
	write("small.txt", 10)
	write("big/"+UploadStagingPrefix+"x", 9999)
	_ = os.Mkdir(filepath.Join(dir, "empty"), 0o755)
	s := Sizes(context.Background(), dir)
	if s.Size != 4010 || s.Files != 3 || s.Folders != 3 || len(s.Items) != 3 {
		t.Fatalf("totals %+v", s)
	}
	if s.Items[0].Name != "big" || s.Items[0].Size != 4000 || s.Items[0].Files != 2 || s.Items[0].Type != "folder" {
		t.Fatalf("first %+v", s.Items[0])
	}
	if s.Items[1].Name != "small.txt" || s.Items[1].Type != "file" || s.Items[2].Name != "empty" || s.Items[2].Size != 0 {
		t.Fatalf("order %+v", s.Items)
	}
}

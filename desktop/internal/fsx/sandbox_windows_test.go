package fsx

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

// A junction inside an allowed folder that points outside must be refused
// (junctions need no special privilege on Windows, unlike symlinks).
func TestJunctionEscapeRefused(t *testing.T) {
	dir := t.TempDir()
	allowed, outside := filepath.Join(dir, "allowed"), filepath.Join(dir, "outside")
	os.MkdirAll(allowed, 0o755)
	os.MkdirAll(outside, 0o755)
	os.WriteFile(filepath.Join(outside, "secret.txt"), []byte("x"), 0o644)
	j := filepath.Join(allowed, "j")
	if out, err := exec.Command("cmd", "/c", "mklink", "/J", j, outside).CombinedOutput(); err != nil {
		t.Skipf("mklink failed: %v %s", err, out)
	}
	sb := NewSandbox(false, []string{allowed})
	for _, p := range []string{j, filepath.Join(j, "secret.txt"), filepath.Join(j, "new-file.txt")} {
		if err := sb.Check(p); err == nil {
			t.Errorf("%s: junction escape allowed", p)
		}
	}
	if err := sb.Check(filepath.Join(allowed, "ok.txt")); err != nil {
		t.Errorf("normal path refused: %v", err)
	}
}

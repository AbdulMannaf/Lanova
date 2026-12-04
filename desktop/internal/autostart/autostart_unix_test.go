//go:build !windows

package autostart

import (
	"os"
	"strings"
	"testing"
)

func TestDesktopEntry(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	if Enabled() {
		t.Fatal("enabled before install")
	}
	if err := Sync(true); err != nil {
		t.Fatal(err)
	}
	f, _ := desktopFile()
	b, err := os.ReadFile(f)
	if err != nil || !strings.Contains(string(b), Flag) || !strings.Contains(string(b), "Exec=\"") {
		t.Fatalf("entry = %q, %v", b, err)
	}
	if err := Sync(false); err != nil || Enabled() {
		t.Fatalf("remove: %v enabled=%v", err, Enabled())
	}
	if err := Sync(false); err != nil {
		t.Fatal("removing twice must not fail:", err)
	}
}

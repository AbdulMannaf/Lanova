package fsx

import (
	"os"
	"path/filepath"
	"testing"
)

// Uses non-existent names inside real system folders: protection is path-based,
// so a regression can never touch real system files.
func TestWindowsProtectedLocations(t *testing.T) {
	sys := os.Getenv("SystemRoot")
	drive := filepath.VolumeName(sys) + `\`
	users := filepath.Dir(os.Getenv("USERPROFILE"))
	cases := map[string]string{
		drive:                                    ProtectItem, // drive root
		sys:                                      ProtectTree,
		filepath.Join(sys, "System32", "x-none"): ProtectTree,
		filepath.Join(os.Getenv("ProgramFiles"), "x-none"): ProtectTree,
		filepath.Join(drive, "pagefile.sys"):               ProtectTree,
		filepath.Join(drive, "$Recycle.Bin"):               ProtectTree,
		users:                                              ProtectItem,
		os.Getenv("USERPROFILE"):                           ProtectItem,
		filepath.Join(os.Getenv("USERPROFILE"), "lanova-none-folder"): ProtectNone,
		filepath.Join(drive, "lanova-none-folder"):                    ProtectNone,
	}
	for p, want := range cases {
		if got := Protection(p); got != want {
			t.Errorf("%s: got %q want %q", p, got, want)
		}
	}
	if CheckModify(filepath.Join(sys, "x-none")) == nil || CheckWriteInto(sys) == nil {
		t.Error("system folder must refuse changes")
	}
	if CheckWriteInto(users) != nil {
		t.Error("creating inside the Users container must stay allowed")
	}
}

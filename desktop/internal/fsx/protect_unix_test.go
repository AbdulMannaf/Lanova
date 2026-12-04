//go:build !windows

package fsx

import "testing"

func TestLinuxProtectedLocations(t *testing.T) {
	cases := map[string]string{
		"/": ProtectItem, "/etc": ProtectTree, "/etc/x-none": ProtectTree, "/usr/bin/x-none": ProtectTree,
		"/home": ProtectItem, "/tmp/lanova-none": ProtectNone,
	}
	for p, want := range cases {
		if got := Protection(p); got != want {
			t.Errorf("%s: got %q want %q", p, got, want)
		}
	}
}

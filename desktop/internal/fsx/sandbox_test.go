package fsx

import (
	"os"
	"path/filepath"
	"testing"
)

func TestIDRoundTripAndRejects(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "Unicode नाम with spaces")
	got, err := DecodeID(EncodeID(p))
	if err != nil || got != p {
		t.Fatalf("round trip: %q %v", got, err)
	}
	for _, bad := range []string{"", "root", "x123", "p!!!", "p" + "Li4vZXRj" /* "../etc" relative */} {
		if _, err := DecodeID(bad); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
}

func TestSandboxScopes(t *testing.T) {
	dir := t.TempDir()
	a := filepath.Join(dir, "a")
	sb := NewSandbox(false, []string{a, filepath.Join(dir, "missing")})
	if len(sb.Roots()) != 0 {
		t.Fatal("missing roots must be ignored")
	}
	mk(t, a)
	sb = NewSandbox(false, []string{a})
	if sb.Check(filepath.Join(a, "x", "y")) != nil {
		t.Error("child refused")
	}
	for _, p := range []string{dir, filepath.Join(dir, "ab"), filepath.Join(dir, "b"), "relative"} {
		if sb.Check(p) == nil {
			t.Errorf("%s allowed", p)
		}
	}
}

func TestValidName(t *testing.T) {
	for _, n := range []string{"report.pdf", "रिपोर्ट", "a b", ".hidden"} {
		if !ValidName(n) {
			t.Errorf("%q refused", n)
		}
	}
	for _, n := range []string{"", ".", "..", "a/b", `a\b`, "a:b", "trailing.", "trailing ", "x\x01"} {
		if ValidName(n) {
			t.Errorf("%q accepted", n)
		}
	}
}

func mk(t *testing.T, p string) {
	t.Helper()
	if err := mkdirAll(p); err != nil {
		t.Fatal(err)
	}
}

func mkdirAll(p string) error { return os.MkdirAll(p, 0o755) }

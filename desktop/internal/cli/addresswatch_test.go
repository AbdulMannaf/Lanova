package cli

import (
	"bytes"
	"strings"
	"testing"
	"time"

	"lanova/desktop/internal/netinfo"
	"lanova/desktop/internal/server"
)

func status(urls ...string) server.Status {
	s := server.Status{State: server.Running}
	for _, u := range urls {
		kind := "ipv4"
		if strings.Contains(u, "localhost") {
			kind = "local"
		}
		s.Addresses = append(s.Addresses, netinfo.Address{URL: u, Kind: kind, Interface: "eth0"})
	}
	return s
}

func TestAddressWatch(t *testing.T) {
	w := newAddressWatch(status("http://localhost:7468", "http://192.168.1.5:7468"))
	var out bytes.Buffer
	w.out = &out
	w.now = func() time.Time { return time.Date(2026, 1, 1, 10, 0, 0, 0, time.UTC) }

	w.update(status("http://localhost:7468", "http://192.168.1.5:7468"))
	if out.Len() != 0 {
		t.Fatalf("no change should print nothing, got %q", out.String())
	}

	w.update(status("http://localhost:7468", "http://10.0.0.7:7468"))
	got := out.String()
	for _, want := range []string{"Network addresses changed", "+ Network: http://10.0.0.7:7468/ (eth0)", "- Removed:  http://192.168.1.5:7468/", "➜ Local:   http://localhost:7468/"} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in:\n%s", want, got)
		}
	}
	if strings.Contains(got, "+ Local") {
		t.Errorf("unchanged address reported as new:\n%s", got)
	}

	out.Reset()
	w.update(server.Status{State: server.Stopped})
	if !strings.Contains(out.String(), "- Removed:  http://10.0.0.7:7468/") || strings.Contains(out.String(), "Now reachable") {
		t.Errorf("stopping should remove every address:\n%s", out.String())
	}
}

func TestAddressWatchRedrawsInTerminal(t *testing.T) {
	w := newAddressWatch(status("http://localhost:7468", "http://192.168.1.5:7468"))
	var out bytes.Buffer
	cleared := 0
	w.out = &out
	w.clear = func() { cleared++; out.Reset() }
	w.now = func() time.Time { return time.Date(2026, 1, 1, 10, 0, 0, 0, time.UTC) }

	w.update(status("http://localhost:7468", "http://192.168.1.5:7468"))
	if cleared != 0 {
		t.Fatal("no change must not clear the screen")
	}
	w.update(status("http://localhost:7468", "http://10.0.0.7:7468"))
	got := out.String()
	if cleared != 1 {
		t.Fatalf("cleared %d times", cleared)
	}
	for _, want := range []string{"Status:   running", "➜ Network: http://10.0.0.7:7468/", "Network changed at 10:00:00", "+ Network: http://10.0.0.7:7468/ (eth0)", "- Removed:  http://192.168.1.5:7468/", "Press Ctrl+C to stop."} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in:\n%s", want, got)
		}
	}
	if strings.Contains(got, "192.168.1.5:7468/\n  ➜") || strings.Contains(got, "Now reachable") {
		t.Errorf("old block left in the redraw:\n%s", got)
	}
}

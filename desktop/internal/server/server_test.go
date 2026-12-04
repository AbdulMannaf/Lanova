package server

import (
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"lanova/desktop/internal/config"
)

func api() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { writeJSON(w, 200, map[string]string{"ok": "1"}) })
}

func TestLANOnly(t *testing.T) {
	h := New(api()).Handler()
	cases := map[string]int{
		"127.0.0.1:5000":    200,
		"192.168.1.20:5000": 200,
		"10.1.2.3:5000":     200,
		"172.16.0.9:5000":   200,
		"169.254.10.1:5000": 200,
		"[::1]:5000":        200,
		"8.8.8.8:5000":      403,
		"100.64.0.1:5000":   403, // carrier-grade NAT is not a LAN
	}
	for remote, want := range cases {
		r := httptest.NewRequest("GET", "/api/x", nil)
		r.RemoteAddr = remote
		r.Host = "127.0.0.1:8080"
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != want {
			t.Errorf("%s: got %d want %d", remote, w.Code, want)
		}
	}
}

func TestHostCheck(t *testing.T) {
	for host, ok := range map[string]bool{
		"localhost:8080":    true,
		"127.0.0.1:8080":    true,
		"192.168.1.5:8080":  true,
		"[::1]:8080":        true,
		"evil.example:8080": false,
		"":                  false,
	} {
		if got := allowedHost(host); got != ok {
			t.Errorf("%q: got %v", host, got)
		}
	}
}

func TestSecurityHeadersAndSPAFallback(t *testing.T) {
	h := New(api()).Handler()
	r := httptest.NewRequest("GET", "/some/deep/link", nil)
	r.Host = "localhost:8080"
	r.RemoteAddr = "127.0.0.1:1"
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Header().Get("X-Content-Type-Options") != "nosniff" || w.Header().Get("Content-Security-Policy") == "" {
		t.Fatal("security headers missing")
	}
	if w.Code != 200 && w.Code != 503 { // 503 = build without embedded UI
		t.Fatalf("unexpected status %d", w.Code)
	}
}

func freePort(t *testing.T) int {
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	return ln.Addr().(*net.TCPAddr).Port
}

func TestStartStopRestartAndPortInUse(t *testing.T) {
	port := freePort(t)
	m := New(api())
	cfg := config.ServerConfig{Port: port, BindAddresses: []string{"127.0.0.1"}}
	if err := m.Start(cfg); err != nil {
		t.Fatal(err)
	}
	if s := m.Status(); s.State != Running || len(s.Addresses) < 2 {
		t.Fatalf("bad status %+v", s)
	}
	// A second server on the same port must fail with a clear error.
	if err := New(api()).Start(cfg); err == nil {
		t.Fatal("expected port-in-use error")
	}
	if err := m.Restart(cfg); err != nil {
		t.Fatal(err)
	}
	if err := m.Stop(5 * time.Second); err != nil {
		t.Fatal(err)
	}
	if m.Status().State != Stopped {
		t.Fatal("not stopped")
	}
}

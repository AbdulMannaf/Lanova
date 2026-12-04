package webui

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

func testFS() fstest.MapFS {
	return fstest.MapFS{
		"indigo/index.html":       {Data: []byte("indigo")},
		"indigo/assets/old-a1.js": {Data: []byte("old chunk")},
		"indigo/favicon.svg":      {Data: []byte("icon")},
		"aurora/index.html":       {Data: []byte("aurora")},
		"aurora/assets/new-b2.js": {Data: []byte("new chunk")},
		"broken/readme.txt":       {Data: []byte("no index")},
	}
}

func get(t *testing.T, h http.Handler, p string) (int, string, string) {
	t.Helper()
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, p, nil))
	return rec.Code, strings.TrimSpace(rec.Body.String()), rec.Header().Get("Cache-Control")
}

func TestThemesAndResolve(t *testing.T) {
	fsys := testFS()
	if got := strings.Join(themesIn(fsys), ","); got != "aurora,indigo" {
		t.Fatalf("themes = %q", got)
	}
	for in, want := range map[string]string{"aurora": "aurora", "indigo": "indigo", "": "aurora", "missing": "aurora", "broken": "aurora"} {
		if got := resolveIn(fsys, in); got != want {
			t.Errorf("resolve(%q) = %q, want %q", in, got, want)
		}
	}
	if got := resolveIn(fstest.MapFS{"indigo/index.html": {}}, "x"); got != "indigo" {
		t.Errorf("without aurora resolve = %q", got)
	}
}

func TestHandlerServesSelectedThemeWithFallback(t *testing.T) {
	theme := "aurora"
	h := handlerFor(testFS(), func() string { return theme })

	if code, body, cc := get(t, h, "/"); code != 200 || body != "aurora" || cc != "no-cache" {
		t.Fatalf("/ = %d %q %q", code, body, cc)
	}
	// Deep links fall back to the active theme's index.html.
	if _, body, _ := get(t, h, "/some/where"); body != "aurora" {
		t.Fatalf("deep link body = %q", body)
	}
	// A page opened on the previous theme still loads its chunks after the switch.
	if code, body, cc := get(t, h, "/assets/old-a1.js"); code != 200 || body != "old chunk" || !strings.Contains(cc, "immutable") {
		t.Fatalf("old chunk = %d %q %q", code, body, cc)
	}
	if _, body, _ := get(t, h, "/favicon.svg"); body != "icon" {
		t.Fatalf("shared file = %q", body)
	}
	// Switching applies to the next page load, with no restart.
	theme = "unknown"
	if _, body, _ := get(t, h, "/"); body != "aurora" {
		t.Fatalf("fallback index = %q", body)
	}
	// Paths cannot climb out of the theme folder.
	if code, body, _ := get(t, h, "/../aurora/index.html"); code == 200 && body == "aurora" {
		t.Fatalf("traversal served another theme's index")
	}
}

func TestHandlerWithoutBuild(t *testing.T) {
	h := handlerFor(fstest.MapFS{}, func() string { return "" })
	if code, _, _ := get(t, h, "/"); code != http.StatusServiceUnavailable {
		t.Fatalf("code = %d", code)
	}
}

func TestBrowserCookieOverridesHostDefault(t *testing.T) {
	h := handlerFor(testFS(), func() string { return "aurora" })
	req := func(cookie string) (string, string) {
		rec := httptest.NewRecorder()
		r := httptest.NewRequest(http.MethodGet, "/", nil)
		if cookie != "" {
			r.AddCookie(&http.Cookie{Name: CookieName, Value: cookie})
		}
		h.ServeHTTP(rec, r)
		return strings.TrimSpace(rec.Body.String()), rec.Header().Get("Vary")
	}
	if body, vary := req("indigo"); body != "indigo" || vary != "Cookie" {
		t.Fatalf("cookie indigo = %q vary %q", body, vary)
	}
	for _, bad := range []string{"missing", "broken", "../indigo"} {
		if body, _ := req(bad); body != "aurora" {
			t.Errorf("cookie %q = %q, want host default", bad, body)
		}
	}
}

// Package webui serves the production builds of the web interface themes
// (web/<theme>/dist), embedded into the binary by scripts/build.* which copies
// each into ./static/<theme>/. Only compiled builds are embedded, never sources.
package webui

import (
	"embed"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"slices"
	"sort"
	"strings"
)

//go:embed all:static
var embedded embed.FS

// Go reads MIME types from the OS (the Windows registry often lacks .mjs), so
// register what the web UI needs: module workers must be served as JavaScript.
func init() {
	for ext, typ := range map[string]string{".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
		".svg": "image/svg+xml", ".woff2": "font/woff2", ".woff": "font/woff", ".json": "application/json", ".wasm": "application/wasm"} {
		_ = mime.AddExtensionType(ext, typ)
	}
}

// Default is the theme served when none is configured or the configured one is
// missing; Base is the last resort (the theme that owns the application code).
const (
	Default = "aurora"
	Base    = "indigo"
)

// CookieName holds a browser's own theme choice (set by the web interface's
// Settings page). It overrides the host default when that theme is packaged.
const CookieName = "lanova_theme"

// root is the embedded tree: static/<theme>/index.html, one folder per web/<theme>/dist.
var root, _ = fs.Sub(embedded, "static")

// Themes lists the embedded themes that have an index.html, Default first.
func Themes() []string { return themesIn(root) }

func themesIn(fsys fs.FS) []string {
	entries, _ := fs.ReadDir(fsys, ".")
	var out []string
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		if _, err := fs.Stat(fsys, e.Name()+"/index.html"); err == nil {
			out = append(out, e.Name())
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i] == Default && out[j] != Default })
	return out
}

// Resolve returns the theme that is actually served for a configured name:
// the name if embedded, else Default, else Base, else the first embedded theme ("" if none).
func Resolve(name string) string { return resolveIn(root, name) }

func resolveIn(fsys fs.FS, name string) string {
	themes := themesIn(fsys)
	for _, want := range []string{name, Default, Base} {
		if want != "" && slices.Contains(themes, want) {
			return want
		}
	}
	if len(themes) > 0 {
		return themes[0]
	}
	return ""
}

// ThemesFor lists the embedded themes with the given theme first, then alphabetically
// (ServerInfo.webThemes.available).
func ThemesFor(first string) []string {
	out := Themes()
	sort.SliceStable(out, func(i, j int) bool { return out[i] == first && out[j] != first })
	return out
}

// Available reports whether a frontend build was embedded.
func Available() bool { return len(Themes()) > 0 }

// Handler serves the browser's own theme (CookieName) if packaged, else the host
// default theme() names (read per request, so a change applies
// on the next page load without a restart). Any path that is not a file returns
// index.html (the UI uses hash routing, so deep links normally never reach the
// server). A file missing from the active theme is looked up in the other
// themes, so a page opened before a theme switch keeps loading its lazy chunks
// and never breaks mid-operation.
func Handler(theme func() string) http.Handler { return handlerFor(root, theme) }

func handlerFor(fsys fs.FS, theme func() string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		active := resolveIn(fsys, theme())
		if c, err := r.Cookie(CookieName); err == nil && slices.Contains(themesIn(fsys), c.Value) {
			active = c.Value
		}
		if active == "" {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte(notBuilt))
			return
		}
		p := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
		if p == "" || p == "index.html" {
			serveIndex(w, r, fsys, active)
			return
		}
		dir := ""
		for _, t := range append([]string{active}, themesIn(fsys)...) {
			if st, err := fs.Stat(fsys, t+"/"+p); err == nil && !st.IsDir() {
				dir = t
				break
			}
		}
		if dir == "" {
			serveIndex(w, r, fsys, active)
			return
		}
		if strings.HasPrefix(p, "assets/") {
			// Vite file names are content-hashed.
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		}
		sub, _ := fs.Sub(fsys, dir)
		http.ServeFileFS(w, r, sub, p)
	})
}

func serveIndex(w http.ResponseWriter, r *http.Request, fsys fs.FS, theme string) {
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Add("Vary", "Cookie")
	sub, _ := fs.Sub(fsys, theme)
	http.ServeFileFS(w, r, sub, "index.html")
}

const notBuilt = `<!doctype html><meta charset="utf-8"><title>Lanova</title>
<body style="font-family:system-ui;max-width:36rem;margin:4rem auto;line-height:1.5">
<h1>Web interface not included</h1>
<p>This Lanova build does not contain the web interface. Build it with
<code>desktop/scripts/build.ps1</code> (Windows) or <code>desktop/scripts/build.sh</code> (Linux).</p>`

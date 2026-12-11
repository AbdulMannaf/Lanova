package api

import (
	"errors"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"lanova/desktop/internal/auth"
	"lanova/desktop/internal/files"
	"lanova/desktop/internal/fsx"
)

// GET /files/{id}/link-target (docs/API.md "Shortcuts and links").

type linkTargetJSON struct {
	Kind   string      `json:"kind"`
	Target *files.Item `json:"target"`
	URL    *string     `json:"url"`
}

func writeOutside(w http.ResponseWriter) {
	writeErr(w, http.StatusForbidden, "outside", "The shortcut points to a location outside your accessible folders.")
}

func writeNotLink(w http.ResponseWriter) {
	writeErr(w, http.StatusNotFound, "not_link", "This item is not a shortcut.")
}

func (a *API) linkTarget(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermBrowse) {
		return
	}
	p, err := fsx.DecodeID(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	// The shortcut itself must be in the user's locations: its folder is
	// checked, the item is not followed (a link may point anywhere).
	if c.sb.IsRoot(p) || filepath.Dir(p) == p {
		err = c.sb.Check(p)
	} else {
		err = c.sb.Check(filepath.Dir(p))
	}
	if err != nil {
		fail(w, err)
		return
	}
	info, err := os.Lstat(p)
	if err != nil {
		fail(w, err)
		return
	}
	dir := filepath.Dir(p)
	if info.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0 {
		if t, err := os.Readlink(p); err == nil {
			a.writeLinkTarget(w, r, c, "symlink", resolveAgainst(dir, cleanLinkPath(t)))
			return
		}
	}
	kind := files.ShortcutKind(info.Name())
	if kind == "" || !info.Mode().IsRegular() || info.Size() > files.MaxShortcutSize {
		writeNotLink(w)
		return
	}
	data, err := readSmall(p)
	if err != nil {
		writeNotLink(w)
		return
	}
	if kind == "lnk" {
		local, rel, err := files.ParseLnkTargets(data)
		if err != nil {
			writeNotLink(w)
			return
		}
		first := local
		if first == "" {
			first, rel = rel, ""
		}
		it, status, code := a.checkTarget(r, c, resolveAgainst(dir, nativeSeparators(first)))
		// A shortcut copied from another computer: its local path is missing or
		// outside, but its relative path may still lead to an item here.
		if status != http.StatusOK && rel != "" {
			if it2, s2, _ := a.checkTarget(r, c, resolveAgainst(dir, nativeSeparators(rel))); s2 == http.StatusOK {
				it, status = it2, s2
			}
		}
		a.writeChecked(w, kind, it, status, code)
		return
	}
	raw, err := files.ParseShortcut(kind, data)
	if err != nil {
		writeNotLink(w)
		return
	}
	if isDrivePath(raw) || !strings.Contains(raw, ":") {
		a.writeLinkTarget(w, r, c, kind, resolveAgainst(dir, nativeSeparators(raw)))
		return
	}
	u, err := url.Parse(raw)
	if err != nil {
		writeNotLink(w)
		return
	}
	switch strings.ToLower(u.Scheme) {
	case "http", "https":
		if u.Host == "" {
			writeNotLink(w)
			return
		}
		writeJSON(w, http.StatusOK, linkTargetJSON{Kind: kind, URL: &raw})
	case "file":
		a.writeLinkTarget(w, r, c, kind, fileURLPath(u))
	default:
		writeErr(w, http.StatusBadRequest, "unsupported", "This kind of link cannot be opened.")
	}
}

func readSmall(p string) ([]byte, error) {
	f, err := os.Open(p)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, files.MaxShortcutSize+1))
	if err != nil || len(b) > files.MaxShortcutSize {
		return nil, files.ErrNotShortcut
	}
	return b, nil
}

// writeLinkTarget checks target like any path of a request and returns it as an item.
func (a *API) writeLinkTarget(w http.ResponseWriter, r *http.Request, c *reqCtx, kind, target string) {
	it, status, code := a.checkTarget(r, c, target)
	a.writeChecked(w, kind, it, status, code)
}

func (a *API) writeChecked(w http.ResponseWriter, kind string, it *files.Item, status int, code string) {
	switch {
	case status == http.StatusOK:
		writeJSON(w, http.StatusOK, linkTargetJSON{Kind: kind, Target: it})
	case code == "target_missing":
		writeErr(w, http.StatusNotFound, "target_missing", "The shortcut's target does not exist.")
	default:
		writeOutside(w)
	}
}

// checkTarget returns the item at target, or 404 target_missing / 403 outside.
// Anything not visible to the user is "outside", without saying whether or
// where it exists.
func (a *API) checkTarget(r *http.Request, c *reqCtx, target string) (*files.Item, int, string) {
	outside := func() (*files.Item, int, string) { return nil, http.StatusForbidden, "outside" }
	if target == "" || strings.ContainsRune(target, 0) || !filepath.IsAbs(target) {
		return outside()
	}
	target = filepath.Clean(target)
	if c.sb.Check(target) != nil || fsx.Protection(target) == fsx.ProtectTree {
		return outside()
	}
	info, err := os.Stat(target)
	if err != nil {
		// A dangling link on the way may point anywhere: only a plainly missing
		// item inside the user's locations is reported as missing.
		if _, lerr := os.Lstat(target); errors.Is(err, fs.ErrNotExist) && errors.Is(lerr, fs.ErrNotExist) {
			return nil, http.StatusNotFound, "target_missing"
		}
		return outside()
	}
	if real, err := fsx.RealPath(target); err != nil || fsx.Protection(real) == fsx.ProtectTree {
		return outside()
	}
	f, err := os.Open(target) // readable by the host process
	if err != nil {
		return outside()
	}
	f.Close()
	it := files.NewItem(c.sb, target, info, a.starredSet(r.Context(), c.user.ID))
	return &it, http.StatusOK, ""
}

// cleanLinkPath removes Windows NT namespace prefixes from a link target.
func cleanLinkPath(t string) string {
	switch {
	case strings.HasPrefix(t, `\\?\UNC\`):
		return `\\` + t[len(`\\?\UNC\`):]
	case strings.HasPrefix(t, `\??\UNC\`):
		return `\\` + t[len(`\??\UNC\`):]
	case strings.HasPrefix(t, `\\?\`), strings.HasPrefix(t, `\??\`):
		return t[4:]
	}
	return t
}

func resolveAgainst(dir, p string) string {
	if p == "" {
		return ""
	}
	if !filepath.IsAbs(p) {
		// A rooted path without a drive ("\x") is not accepted on Windows.
		if runtime.GOOS == "windows" && (strings.HasPrefix(p, `\`) || strings.HasPrefix(p, "/")) {
			return ""
		}
		p = filepath.Join(dir, p)
	}
	return filepath.Clean(p)
}

// nativeSeparators: shortcut paths use backslashes; on Linux they become slashes.
func nativeSeparators(p string) string {
	if runtime.GOOS != "windows" {
		if isDrivePath(p) || strings.HasPrefix(p, `\\`) {
			return "" // a Windows drive or network path cannot be on this host
		}
		return strings.ReplaceAll(p, `\`, "/")
	}
	return p
}

func isDrivePath(s string) bool {
	return len(s) >= 2 && s[1] == ':' && ((s[0] >= 'a' && s[0] <= 'z') || (s[0] >= 'A' && s[0] <= 'Z'))
}

// fileURLPath converts a file: URL to a local path ("" when it cannot be one).
func fileURLPath(u *url.URL) string {
	p := u.Path
	if u.Opaque != "" || p == "" {
		return ""
	}
	host := u.Host
	if strings.EqualFold(host, "localhost") {
		host = ""
	}
	if runtime.GOOS == "windows" {
		if host != "" {
			return filepath.FromSlash("//" + host + p)
		}
		if strings.HasPrefix(p, "/") && isDrivePath(p[1:]) {
			p = p[1:]
		}
		return filepath.FromSlash(p)
	}
	if host != "" {
		return ""
	}
	return p
}

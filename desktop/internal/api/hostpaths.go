package api

import (
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"lanova/desktop/internal/auth"
	"lanova/desktop/internal/files"
	"lanova/desktop/internal/fsx"
)

// maxHostPaths bounds one POST /files/paths request.
const maxHostPaths = 1000

// hostPaths returns the absolute path on the host of each item, in the host's own format
// (docs/API.md "Host paths").
func (a *API) hostPaths(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermBrowse) {
		return
	}
	var body struct {
		IDs []string `json:"ids"`
	}
	if err := decode(r, &body); err != nil || len(body.IDs) == 0 || len(body.IDs) > maxHostPaths {
		writeErr(w, http.StatusBadRequest, "invalid", "Invalid request.")
		return
	}
	out := make([]string, len(body.IDs))
	for i, id := range body.IDs {
		p, err := c.sb.Resolve(id)
		if err != nil {
			fail(w, err)
			return
		}
		out[i] = p
	}
	writeJSON(w, http.StatusOK, map[string]any{"paths": out})
}

// resolveHostPath opens a typed host path: the item when it exists inside the user's locations,
// otherwise 404 (also outside them, so the answer does not reveal what exists elsewhere).
func (a *API) resolveHostPath(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermBrowse) {
		return
	}
	var body struct {
		Path string `json:"path"`
	}
	if err := decode(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid", "Invalid request.")
		return
	}
	p, ok := cleanHostPath(body.Path)
	if !ok {
		writeErr(w, http.StatusBadRequest, "invalid_path", "Enter a full path on the host.")
		return
	}
	notFound := func() { writeErr(w, http.StatusNotFound, "not_found", "Nothing exists at this path.") }
	if _, err := os.Stat(p); err != nil {
		notFound()
		return
	}
	if err := c.sb.Check(p); err != nil {
		notFound()
		return
	}
	it, err := files.Stat(c.sb, p, a.starredSet(r.Context(), c.user.ID))
	if err != nil {
		if errors.Is(err, fsx.ErrOutsideScope) || os.IsNotExist(err) {
			notFound()
			return
		}
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, it)
}

// cleanHostPath turns typed text into a clean absolute path: surrounding quotes and spaces are
// dropped, "/" is accepted on Windows and "C:" means the drive root.
func cleanHostPath(s string) (string, bool) {
	s = strings.TrimSpace(s)
	s = strings.Trim(s, `"'`)
	if s == "" || strings.ContainsRune(s, 0) {
		return "", false
	}
	if runtime.GOOS == "windows" {
		s = filepath.FromSlash(s)
		if len(s) == 2 && s[1] == ':' {
			s += `\`
		}
	}
	if !filepath.IsAbs(s) {
		return "", false
	}
	return filepath.Clean(s), true
}

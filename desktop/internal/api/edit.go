package api

import (
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"lanova/desktop/internal/activity"
	"lanova/desktop/internal/auth"
	"lanova/desktop/internal/files"
	"lanova/desktop/internal/fsx"
)

// GET /files/{id}/type: the file's type from its content (docs/API.md "File type").
func (a *API) fileType(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermBrowse) {
		return
	}
	p, err := c.sb.Resolve(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	info, err := os.Stat(p)
	if err != nil {
		fail(w, err)
		return
	}
	if info.IsDir() {
		writeErr(w, http.StatusBadRequest, "is_folder", "Folders have no file type.")
		return
	}
	ti, err := files.DetectFile(p, strings.TrimPrefix(filepath.Ext(p), "."))
	if err != nil {
		fail(w, err)
		return
	}
	ti.Editable = ti.Text && info.Size() <= files.MaxEditBytes && c.user.Can(auth.PermUpload) &&
		!fsx.ReadOnly(info) && fsx.CheckModify(p) == nil
	writeJSON(w, http.StatusOK, ti)
}

// PUT /files/{id}/content: replace a file's content (the web editor's Save).
// X-Lanova-Base-Modified (the modifiedAt the editor loaded) guards against
// overwriting changes made meanwhile: 409 "modified".
func (a *API) saveContent(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermUpload) {
		return
	}
	p, err := c.sb.Resolve(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	info, err := os.Stat(p)
	if err != nil {
		fail(w, err)
		return
	}
	if info.IsDir() {
		writeErr(w, http.StatusBadRequest, "is_folder", "A folder has no content to save.")
		return
	}
	if err := fsx.CheckModify(p); err != nil {
		fail(w, err)
		return
	}
	if fsx.ReadOnly(info) {
		writeErr(w, http.StatusForbidden, "read_only", "This file is read-only.")
		return
	}
	if base := r.Header.Get("X-Lanova-Base-Modified"); base != "" {
		if t, err := time.Parse(time.RFC3339Nano, base); err == nil && !t.UTC().Truncate(time.Second).Equal(info.ModTime().UTC().Truncate(time.Second)) {
			writeErr(w, http.StatusConflict, "modified", "The file was changed after you opened it.")
			return
		}
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, files.MaxEditBytes))
	if err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			writeErr(w, http.StatusRequestEntityTooLarge, "too_large", "The file is too large to edit here.")
			return
		}
		writeErr(w, http.StatusBadRequest, "invalid", "The content could not be read.")
		return
	}
	if err := writeAtomic(p, body, info.Mode().Perm()); err != nil {
		fail(w, err)
		return
	}
	a.record(r, c, activity.FileEdit, p, false, map[string]any{"size": len(body)})
	it, err := files.Stat(c.sb, p, a.starredSet(r.Context(), c.user.ID))
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, it)
}

// writeAtomic writes next to the file and renames over it, so a failed or
// interrupted save never leaves a half-written file.
func writeAtomic(path string, data []byte, perm os.FileMode) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+".lanova-*")
	if err != nil {
		return err
	}
	name := tmp.Name()
	ok := false
	defer func() {
		if !ok {
			tmp.Close()
			os.Remove(name)
		}
	}()
	if _, err := tmp.Write(data); err != nil {
		return err
	}
	if err := tmp.Sync(); err != nil {
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	_ = os.Chmod(name, perm)
	if err := os.Rename(name, path); err != nil {
		return err
	}
	ok = true
	return nil
}

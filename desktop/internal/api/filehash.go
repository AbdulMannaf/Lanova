package api

import (
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"os"
	"path/filepath"

	"lanova/desktop/internal/auth"
	"lanova/desktop/internal/fsx"
)

// GET /files/{id}/hash (docs/API.md "File hash"): the SHA-256 of a file, so the
// web UI can tell whether a file it is about to upload is already here.
func (a *API) fileHash(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermRead) {
		return
	}
	p, err := fsx.DecodeID(r.PathValue("id"))
	if err == nil {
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
	if !info.Mode().IsRegular() {
		writeErr(w, http.StatusBadRequest, "not_file", "Only files have a hash.")
		return
	}
	sum, n, err := hashFile(r, p)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"sha256": sum, "size": n})
}

// hashFile reads the file once; a closed request stops the read.
func hashFile(r *http.Request, p string) (string, int64, error) {
	f, err := os.Open(p)
	if err != nil {
		return "", 0, err
	}
	defer f.Close()
	h := sha256.New()
	buf := make([]byte, 1<<20)
	var n int64
	for {
		if err := r.Context().Err(); err != nil {
			return "", n, err
		}
		m, err := f.Read(buf)
		h.Write(buf[:m])
		n += int64(m)
		if err == io.EOF {
			return hex.EncodeToString(h.Sum(nil)), n, nil
		}
		if err != nil {
			return "", n, err
		}
	}
}

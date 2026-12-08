package api

import (
	"bytes"
	"fmt"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"

	"lanova/desktop/internal/auth"
	"lanova/desktop/internal/thumbs"
)

// thumbnail serves a small JPEG preview: GET /files/:id/thumbnail?size=<longest edge>.
func (a *API) thumbnail(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermRead) {
		return
	}
	id := r.PathValue("id")
	var p, name string
	if strings.HasPrefix(id, "t") { // in the trash: stored under another name
		e, tp, rel, err := a.trashPath(r, c, id)
		if err != nil {
			fail(w, err)
			return
		}
		p, name = tp, e.Name
		if rel != "" {
			name = path.Base(rel)
		}
	} else {
		rp, err := c.sb.Resolve(id)
		if err != nil {
			fail(w, err)
			return
		}
		p, name = rp, filepath.Base(rp)
	}
	info, err := os.Stat(p)
	if err != nil {
		fail(w, err)
		return
	}
	if info.IsDir() {
		writeErr(w, http.StatusBadRequest, "invalid", "This item is a folder.")
		return
	}
	size, _ := strconv.Atoi(r.URL.Query().Get("size"))
	size = thumbs.ClampSize(size)

	etag := fmt.Sprintf(`"t%s"`, thumbs.Key(p, info.ModTime(), info.Size(), size)[:20])
	w.Header().Set("Cache-Control", "private, max-age=300")
	w.Header().Set("ETag", etag)
	if inm := r.Header.Get("If-None-Match"); inm != "" && strings.Contains(inm, etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}

	res, err := a.thumbs.Get(r.Context(), p, name, info, size)
	switch {
	case err == nil:
	case r.Context().Err() != nil:
		return // the browser went away
	default: // thumbs.ErrNoPreview or a failed generation
		w.Header().Del("ETag")
		w.Header().Set("Cache-Control", "private, no-cache")
		writeErr(w, http.StatusNotFound, "not_found", "No preview for this item.")
		return
	}
	w.Header().Set("Content-Type", res.ContentType)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, "", info.ModTime(), bytes.NewReader(res.Data))
}

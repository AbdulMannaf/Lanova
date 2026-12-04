package api

import (
	"encoding/base64"
	"io/fs"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"

	"lanova/desktop/internal/auth"
	"lanova/desktop/internal/files"
	"lanova/desktop/internal/fsx"
)

// Browsing inside a trashed folder, for preview only (docs/API.md "Trash").
// Items inside it have ids "t<n>.<base64url(relative path)>"; restore, delete
// and download keep acting on the whole trashed item.

// trashPath resolves a trash id, top-level ("t5") or nested ("t5.<rel>"), for
// the caller. rel is "" for the trashed item itself. Links are never followed.
func (a *API) trashPath(r *http.Request, c *reqCtx, id string) (e *files.Entry, p, rel string, err error) {
	row, enc, nested := strings.Cut(id, ".")
	if nested {
		b, derr := base64.RawURLEncoding.DecodeString(enc)
		rel = string(b)
		if derr != nil || !validRel(rel) {
			return nil, "", "", fsx.ErrInvalidID
		}
	}
	if e, err = a.Trash.Get(r.Context(), row, a.trashOwner(c)); err != nil {
		return nil, "", "", err
	}
	if err := c.sb.Check(e.OriginalPath); err != nil {
		return nil, "", "", os.ErrNotExist // the location is no longer the user's: say nothing about it
	}
	p = e.TrashPath
	for _, part := range strings.Split(rel, "/") {
		if part == "" {
			continue
		}
		p = filepath.Join(p, part)
		info, err := os.Lstat(p)
		if err != nil {
			return nil, "", "", err
		}
		if !info.Mode().IsDir() && !info.Mode().IsRegular() {
			return nil, "", "", fsx.ErrInvalidID // links, junctions, devices
		}
	}
	return e, p, rel, nil
}

// validRel accepts a clean, relative, slash-separated path that stays inside.
func validRel(rel string) bool {
	if rel == "" || strings.ContainsAny(rel, "\\\x00") || strings.HasPrefix(rel, "/") || path.Clean(rel) != rel {
		return false
	}
	for _, r := range rel {
		if r < 0x20 || r == 0x7f {
			return false // control characters (newlines…)
		}
	}
	for _, part := range strings.Split(rel, "/") {
		if part == ".." || part == "." || strings.Contains(part, ":") {
			return false
		}
	}
	return filepath.IsLocal(filepath.FromSlash(rel))
}

func nestedID(e *files.Entry, rel string) string {
	if rel == "" {
		return files.TrashID(e.Row)
	}
	return files.TrashID(e.Row) + "." + base64.RawURLEncoding.EncodeToString([]byte(rel))
}

// nestedItem describes rel (not "") inside trashed folder e.
func nestedItem(e *files.Entry, rel string, info fs.FileInfo) files.Item {
	parent := nestedID(e, path.Dir(rel))
	if path.Dir(rel) == "." {
		parent = files.TrashID(e.Row)
	}
	it := files.Item{
		ID: nestedID(e, rel), Name: info.Name(), Type: "file", Size: info.Size(), ParentID: &parent,
		ModifiedAt: info.ModTime().UTC().Format("2006-01-02T15:04:05Z07:00"), CreatedAt: e.DeletedAt, IsTrashed: true, TrashedAt: e.DeletedAt,
		Location: filepath.Join(e.OriginalPath, filepath.FromSlash(path.Dir(rel))),
	}
	if info.IsDir() {
		it.Type, it.Size = "folder", 0
	} else {
		it.Extension, it.MimeType = files.Extension(it.Name), files.MimeType(it.Name)
	}
	return it
}

// trashEntry serves GET /files/{id} for trash ids.
func (a *API) trashEntry(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	id := r.PathValue("id")
	if !strings.Contains(id, ".") {
		a.trashItem(w, r, c)
		return
	}
	e, p, rel, err := a.trashPath(r, c, id)
	if err != nil {
		fail(w, err)
		return
	}
	info, err := os.Lstat(p)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, nestedItem(e, rel, info))
}

// trashContent serves the bytes of a trashed file or of a file inside a trashed folder.
func (a *API) trashContent(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	e, p, rel, err := a.trashPath(r, c, r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	name := e.Name
	if rel != "" {
		name = path.Base(rel)
	}
	a.serveFileAs(w, r, p, name, false)
}

// trashChildren lists a trashed folder or a folder inside one.
func (a *API) trashChildren(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermBrowse) {
		return
	}
	e, p, rel, err := a.trashPath(r, c, r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	if info, err := os.Lstat(p); err != nil {
		fail(w, err)
		return
	} else if !info.IsDir() {
		writeErr(w, http.StatusBadRequest, "invalid", "This item is a file.")
		return
	}
	entries, err := os.ReadDir(p)
	if err != nil {
		fail(w, err)
		return
	}
	out := []files.Item{}
	for _, d := range entries {
		info, err := d.Info()
		if err != nil || (!info.Mode().IsDir() && !info.Mode().IsRegular()) {
			continue // links are never followed
		}
		out = append(out, nestedItem(e, path.Join(rel, d.Name()), info))
	}
	sort.SliceStable(out, func(i, j int) bool {
		if (out[i].Type == "folder") != (out[j].Type == "folder") {
			return out[i].Type == "folder"
		}
		return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name)
	})
	writeJSON(w, http.StatusOK, out)
}

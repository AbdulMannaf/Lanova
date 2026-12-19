package api

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"lanova/desktop/internal/activity"
	"lanova/desktop/internal/auth"
	"lanova/desktop/internal/db"
	"lanova/desktop/internal/files"
	"lanova/desktop/internal/fsx"
)

// starredSet loads the caller's starred paths.
func (a *API) starredSet(ctx context.Context, uid int64) map[string]bool {
	out := map[string]bool{}
	rows, err := a.DB.QueryContext(ctx, `SELECT path FROM stars WHERE user_id = ?`, uid)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var p string
		if rows.Scan(&p) == nil {
			out[p] = true
		}
	}
	return out
}

func (a *API) record(r *http.Request, c *reqCtx, typ, path string, isDir bool, details map[string]any) {
	a.Activity.RecordEvent(r.Context(), activity.Event{Type: typ, UserID: c.user.ID, Actor: c.user.Name(), IP: c.ip, Device: c.device(), Path: path, IsDir: isDir, Details: details})
}

// resolveFolder accepts "root"/"" for the virtual top level (returns "").
func resolveFolder(c *reqCtx, id string) (string, error) {
	if id == "" || id == fsx.RootID || id == "null" {
		return "", nil
	}
	return c.sb.Resolve(id)
}

func (a *API) children(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermBrowse) {
		return
	}
	stars := a.starredSet(r.Context(), c.user.ID)
	dir, err := resolveFolder(c, r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	if dir == "" {
		writeJSON(w, http.StatusOK, files.Roots(c.sb, stars))
		return
	}
	items, err := files.List(c.sb, dir, r.URL.Query().Get("hidden") == "true", stars)
	if err != nil {
		fail(w, err)
		return
	}
	a.live.watch(dir) // live `files` events while a client has this folder open
	writeJSON(w, http.StatusOK, items)
}

func (a *API) folderPath(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermBrowse) {
		return
	}
	dir, err := resolveFolder(c, r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	if dir == "" {
		writeJSON(w, http.StatusOK, []files.Item{})
		return
	}
	writeJSON(w, http.StatusOK, files.Ancestors(c.sb, dir, a.starredSet(r.Context(), c.user.ID)))
}

// folderTree returns the top-level locations and their direct sub-folders
// (a full tree of a real disk is never built; clients load folders lazily).
func (a *API) folderTree(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermBrowse) {
		return
	}
	stars := a.starredSet(r.Context(), c.user.ID)
	out := files.Roots(c.sb, stars)
	for _, root := range c.sb.Roots() {
		kids, err := files.List(c.sb, root, false, stars)
		if err != nil {
			continue
		}
		for _, k := range kids {
			if k.Type == "folder" {
				out = append(out, k)
			}
		}
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *API) fileByID(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermBrowse) {
		return
	}
	if strings.HasPrefix(r.PathValue("id"), "t") {
		a.trashEntry(w, r, c)
		return
	}
	p, err := c.sb.Resolve(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	it, err := files.Stat(c.sb, p, a.starredSet(r.Context(), c.user.ID))
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, it)
}

func (a *API) createFolder(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermCreate) {
		return
	}
	var body struct {
		Name     string  `json:"name"`
		ParentID *string `json:"parentId"`
	}
	if err := decode(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid", "Invalid request.")
		return
	}
	pid := ""
	if body.ParentID != nil {
		pid = *body.ParentID
	}
	parent, err := resolveFolder(c, pid)
	if err != nil {
		fail(w, err)
		return
	}
	if parent == "" {
		writeErr(w, http.StatusForbidden, "read_only", "Folders cannot be created at the top level. Open a drive or folder first.")
		return
	}
	p, err := files.CreateFolder(c.sb, parent, body.Name)
	if err != nil {
		fail(w, err)
		return
	}
	a.record(r, c, activity.FileCreate, p, true, nil)
	it, err := files.Stat(c.sb, p, nil)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, it)
}

func (a *API) rename(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermRename) {
		return
	}
	var body struct {
		Name string `json:"name"`
	}
	if err := decode(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid", "Invalid request.")
		return
	}
	p, err := c.sb.Resolve(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	np, err := files.Rename(c.sb, p, body.Name)
	if err != nil {
		fail(w, err)
		return
	}
	a.moveStars(r.Context(), p, np)
	info, _ := os.Stat(np)
	a.record(r, c, activity.FileRename, np, info != nil && info.IsDir(), map[string]any{"from": filepath.Base(p), "fromPath": p})
	it, _ := files.Stat(c.sb, np, a.starredSet(r.Context(), c.user.ID))
	writeJSON(w, http.StatusOK, it)
}

// moveStars keeps stars attached to renamed/moved items (all users).
// The new paths are computed in Go (no engine-specific string functions); a
// star that already exists at the new path is kept once.
func (a *API) moveStars(ctx context.Context, from, to string) {
	err := a.DB.InTx(ctx, func(tx *db.Tx) error {
		d := tx.Dialect()
		rows, err := tx.QueryContext(ctx, `SELECT user_id, path FROM stars WHERE path = ? OR path LIKE ? ESCAPE '!'`,
			from, d.LikePrefix(from+string(filepath.Separator)))
		if err != nil {
			return err
		}
		type star struct {
			uid  int64
			path string
		}
		var list []star
		for rows.Next() {
			var s star
			if err := rows.Scan(&s.uid, &s.path); err != nil {
				rows.Close()
				return err
			}
			list = append(list, s)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		ins := d.InsertIgnore("stars", []string{"user_id", "path"}, []string{"user_id", "path"})
		for _, s := range list {
			if s.path != from && !strings.HasPrefix(s.path, from+string(filepath.Separator)) {
				continue // LIKE is case-insensitive on some engines; paths are not
			}
			np := to + s.path[len(from):]
			if _, err := tx.ExecContext(ctx, `DELETE FROM stars WHERE user_id = ? AND path = ?`, s.uid, s.path); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, ins, s.uid, np); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		slog.Warn("move stars failed", "err", err)
	}
}

type idsBody struct {
	IDs       []string `json:"ids"`
	Permanent bool     `json:"permanent"`
	Starred   bool     `json:"starred"`
}

func (a *API) resolveAll(c *reqCtx, ids []string) ([]string, error) {
	out := make([]string, 0, len(ids))
	for _, id := range ids {
		p, err := c.sb.Resolve(id)
		if err != nil {
			return nil, err
		}
		if c.sb.IsRoot(p) {
			return nil, &files.OpError{Code: "read_only", Message: "top-level locations cannot be changed"}
		}
		out = append(out, p)
	}
	return out, nil
}

func (a *API) deleteItems(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	var body idsBody
	if err := decode(r, &body); err != nil || len(body.IDs) == 0 {
		writeErr(w, http.StatusBadRequest, "invalid", "Invalid request.")
		return
	}
	perm := auth.PermTrash
	if body.Permanent {
		perm = auth.PermDeletePermanent
	}
	if !need(w, c, perm) {
		return
	}
	// Items already in the trash are deleted from it.
	var paths []string
	for _, id := range body.IDs {
		if strings.HasPrefix(id, "t") {
			e, err := a.Trash.Get(r.Context(), id, a.trashOwner(c))
			if err != nil {
				fail(w, err)
				return
			}
			if err := a.Trash.Delete(r.Context(), e); err != nil {
				fail(w, err)
				return
			}
			a.record(r, c, activity.FileDelete, e.OriginalPath, e.IsDir, nil)
			continue
		}
		p, err := a.resolveAll(c, []string{id})
		if err != nil {
			fail(w, err)
			return
		}
		paths = append(paths, p...)
	}
	for _, p := range paths { // validate the whole selection before changing anything
		if err := fsx.CheckModify(p); err != nil {
			fail(w, err)
			return
		}
	}
	for _, p := range paths {
		info, err := os.Lstat(p)
		if err != nil {
			fail(w, err)
			return
		}
		if body.Permanent {
			err = os.RemoveAll(p)
			a.record(r, c, activity.FileDelete, p, info.IsDir(), nil)
		} else {
			var tid string
			tid, err = a.Trash.MoveID(r.Context(), c.user.ID, p)
			if err == nil {
				a.record(r, c, activity.FileTrash, p, info.IsDir(), map[string]any{"trashId": tid})
			}
		}
		if err != nil {
			fail(w, err)
			return
		}
		_, _ = a.DB.ExecContext(r.Context(), `DELETE FROM stars WHERE path = ?`, p)
	}
	w.WriteHeader(http.StatusNoContent)
}

type transferBody struct {
	ItemIDs             []string              `json:"itemIds"`
	DestinationFolderID *string               `json:"destinationFolderId"`
	Resolution          string                `json:"resolution"`
	Names               map[string]string     `json:"names"`
	Mode                string                `json:"mode"`
	Items               map[string]itemChoice `json:"items"`
}

// itemChoice is the JSON per-item choice (docs/API.md "Per-item choices").
type itemChoice struct {
	Action string `json:"action"`
	Name   string `json:"name"`
	Files  map[string]struct {
		Action string `json:"action"`
		Name   string `json:"name"`
	} `json:"files"`
}

// transferChoices maps per-item choices (item id -> choice) to source paths and
// reports whether any of them replaces something (which needs files.trash).
func transferChoices(c *reqCtx, byID map[string]itemChoice) (map[string]files.Choice, bool, error) {
	if len(byID) == 0 {
		return nil, false, nil
	}
	out := make(map[string]files.Choice, len(byID))
	replaces := false
	for id, ch := range byID {
		p, err := c.sb.Resolve(id)
		if err != nil {
			return nil, false, err
		}
		if ch.Action == "rename" && !fsx.ValidName(ch.Name) {
			return nil, false, &files.OpError{Code: "invalid_name", Message: fmt.Sprintf("%q is not a valid name", ch.Name)}
		}
		fc := map[string]files.FileChoice{}
		for rel, f := range ch.Files {
			if f.Action == "replace" {
				replaces = true
			}
			fc[rel] = files.FileChoice{Action: f.Action, Name: f.Name}
		}
		if ch.Action == "replace" {
			replaces = true
		}
		out[p] = files.Choice{Action: ch.Action, Name: ch.Name, Files: fc}
	}
	return out, replaces, nil
}

// transferNames maps resolution "rename" names (item id -> new name) to source
// paths; other resolutions ignore names.
func transferNames(c *reqCtx, resolution string, byID map[string]string) (map[string]string, error) {
	if resolution != "rename" || len(byID) == 0 {
		return nil, nil
	}
	out := make(map[string]string, len(byID))
	for id, name := range byID {
		p, err := c.sb.Resolve(id)
		if err != nil {
			return nil, err
		}
		if !fsx.ValidName(name) {
			return nil, &files.OpError{Code: "invalid_name", Message: fmt.Sprintf("%q is not a valid name", name)}
		}
		out[p] = name
	}
	return out, nil
}

func (a *API) parseTransfer(w http.ResponseWriter, r *http.Request, c *reqCtx) (srcs []string, dest string, body transferBody, ok bool) {
	if err := decode(r, &body); err != nil || len(body.ItemIDs) == 0 {
		writeErr(w, http.StatusBadRequest, "invalid", "Invalid request.")
		return nil, "", body, false
	}
	did := ""
	if body.DestinationFolderID != nil {
		did = *body.DestinationFolderID
	}
	dest, err := resolveFolder(c, did)
	if err != nil {
		fail(w, err)
		return nil, "", body, false
	}
	if dest == "" {
		writeErr(w, http.StatusForbidden, "read_only", "Items cannot be placed at the top level. Choose a drive or folder.")
		return nil, "", body, false
	}
	for _, id := range body.ItemIDs {
		p, err := c.sb.Resolve(id)
		if err != nil {
			fail(w, err)
			return nil, "", body, false
		}
		srcs = append(srcs, p)
	}
	return srcs, dest, body, true
}

func (a *API) validateMove(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	srcs, dest, body, ok := a.parseTransfer(w, r, c)
	if !ok {
		return
	}
	mode := "move"
	if body.Mode == "copy" {
		mode = "copy"
	}
	writeJSON(w, http.StatusOK, files.Validate(c.sb, srcs, dest, mode))
}

func (a *API) move(w http.ResponseWriter, r *http.Request, c *reqCtx) { a.transfer(w, r, c, "move") }
func (a *API) copy(w http.ResponseWriter, r *http.Request, c *reqCtx) { a.transfer(w, r, c, "copy") }

// transfer runs synchronously for now; the background task queue (stage 7)
// will take over long copy/move operations.
func (a *API) transfer(w http.ResponseWriter, r *http.Request, c *reqCtx, mode string) {
	perm := auth.PermMove
	if mode == "copy" {
		perm = auth.PermCopy
	}
	if !need(w, c, perm) {
		return
	}
	srcs, dest, body, ok := a.parseTransfer(w, r, c)
	if !ok {
		return
	}
	if mode == "move" {
		if _, err := a.resolveAll(c, body.ItemIDs); err != nil {
			fail(w, err)
			return
		}
	}
	choices, replaces, err := transferChoices(c, body.Items)
	if err != nil {
		fail(w, err)
		return
	}
	if (body.Resolution == "replace" || replaces) && !c.user.Can(auth.PermTrash) {
		need(w, c, auth.PermTrash)
		return
	}
	names, err := transferNames(c, body.Resolution, body.Names)
	if err != nil {
		fail(w, err)
		return
	}
	done, err := files.TransferC(c.sb, srcs, dest, mode, body.Resolution, names, choices, func(p string) error {
		return a.Trash.Move(r.Context(), c.user.ID, p) // replaced items stay recoverable
	}, nil)
	typ := activity.FileMove
	if mode == "copy" {
		typ = activity.FileCopy
	}
	for _, pr := range done {
		if mode == "move" {
			a.moveStars(r.Context(), pr.From, pr.To)
		}
		info, _ := os.Stat(pr.To)
		a.record(r, c, typ, pr.To, info != nil && info.IsDir(), map[string]any{"to": filepath.Base(dest), "fromPath": pr.From})
	}
	if err != nil {
		fail(w, err)
		return
	}
	if mode == "copy" {
		out := []files.Item{}
		for _, pr := range done {
			if it, err := files.Stat(c.sb, pr.To, nil); err == nil {
				out = append(out, it)
			}
		}
		writeJSON(w, http.StatusOK, out)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) duplicate(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermCopy) {
		return
	}
	p, err := c.sb.Resolve(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	target := files.UniqueName(p)
	if err := fsx.CheckWriteInto(filepath.Dir(p)); err != nil {
		fail(w, err)
		return
	}
	if err := files.Copy(p, target); err != nil {
		fail(w, err)
		return
	}
	info, _ := os.Stat(target)
	a.record(r, c, activity.FileCopy, target, info != nil && info.IsDir(), nil)
	it, err := files.Stat(c.sb, target, nil)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, it)
}

func (a *API) star(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermStar) {
		return
	}
	var body idsBody
	if err := decode(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid", "Invalid request.")
		return
	}
	for _, id := range body.IDs {
		p, err := c.sb.Resolve(id)
		if err != nil {
			fail(w, err)
			return
		}
		if body.Starred {
			_, err = a.DB.ExecContext(r.Context(), a.DB.Dialect().InsertIgnore("stars", []string{"user_id", "path"}, []string{"user_id", "path"}), c.user.ID, p)
		} else {
			_, err = a.DB.ExecContext(r.Context(), `DELETE FROM stars WHERE user_id = ? AND path = ?`, c.user.ID, p)
		}
		if err != nil {
			fail(w, err)
			return
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

// upload streams multipart parts straight to disk (no buffering in memory).
// The "parentId" field must precede the "files" parts (FormData order).
func (a *API) upload(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermUpload) {
		return
	}
	mr, err := r.MultipartReader()
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid", "Expected a multipart upload.")
		return
	}
	dir := ""
	var saved []files.Item
	for {
		part, err := mr.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			fail(w, err)
			return
		}
		switch part.FormName() {
		case "parentId":
			b, _ := io.ReadAll(io.LimitReader(part, 4096))
			if dir, err = resolveFolder(c, string(b)); err != nil {
				fail(w, err)
				return
			}
			if dir == "" {
				writeErr(w, http.StatusForbidden, "read_only", "Files cannot be uploaded to the top level. Open a drive or folder first.")
				return
			}
		case "files":
			if dir == "" {
				writeErr(w, http.StatusBadRequest, "invalid", "parentId must be sent before the files.")
				return
			}
			name := fileNameOf(part.Header.Get("Content-Disposition"), part.FileName())
			p, err := files.SaveUpload(c.sb, dir, part, name, files.UploadLimits{MaxFileBytes: a.MaxUploadBytes()})
			if err != nil {
				fail(w, err)
				return
			}
			a.record(r, c, activity.FileUpload, p, false, nil)
			if it, err := files.Stat(c.sb, p, nil); err == nil {
				saved = append(saved, it)
			}
		}
		part.Close()
	}
	if saved == nil {
		saved = []files.Item{}
	}
	writeJSON(w, http.StatusCreated, saved)
}

// fileNameOf keeps the relative path of folder uploads (multipart.Part.FileName
// strips directories, which folder uploads need).
func fileNameOf(disposition, fallback string) string {
	if _, params, err := mime.ParseMediaType(disposition); err == nil && params["filename"] != "" {
		return params["filename"]
	}
	return fallback
}

// activeContent types could run script if rendered inline from our origin.
func activeContent(ct string) bool {
	ct = strings.ToLower(ct)
	for _, t := range []string{"html", "svg", "xml", "javascript"} {
		if strings.Contains(ct, t) {
			return true
		}
	}
	return false
}

// archiveContents lists the files and folders inside an archive without extracting it.
func (a *API) archiveContents(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermRead) {
		return
	}
	p, err := c.sb.Resolve(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	limit := archiveListLimit
	if n, err := strconv.Atoi(r.URL.Query().Get("limit")); err == nil && n > 0 && n < limit {
		limit = n
	}
	out, err := files.ListArchive(p, limit)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

// archiveListLimit bounds the entries one listing returns.
const archiveListLimit = 5000

// content serves a file inline (previews, Open in new tab) with Range support.
func (a *API) content(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermRead) {
		return
	}
	if strings.HasPrefix(r.PathValue("id"), "t") { // in the trash (preview)
		a.trashContent(w, r, c)
		return
	}
	p, err := c.sb.Resolve(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	a.serveFile(w, r, c, p, false)
}

func (a *API) serveFile(w http.ResponseWriter, r *http.Request, c *reqCtx, p string, attachment bool) {
	a.serveFileAs(w, r, p, filepath.Base(p), attachment)
}

// serveFileAs serves p under another name (trashed files keep their original name).
func (a *API) serveFileAs(w http.ResponseWriter, r *http.Request, p, name string, attachment bool) {
	f, err := os.Open(p)
	if err != nil {
		fail(w, err)
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || info.IsDir() {
		writeErr(w, http.StatusBadRequest, "invalid", "This item is a folder.")
		return
	}
	ct := files.MimeType(name)
	w.Header().Set("Content-Type", ct)
	w.Header().Set("Cache-Control", "private, no-cache")
	if activeContent(ct) {
		// Never let a file on disk run script in Lanova's origin.
		w.Header().Set("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'")
	}
	disp := "inline"
	if attachment {
		disp = "attachment"
	}
	w.Header().Set("Content-Disposition", mime.FormatMediaType(disp, map[string]string{"filename": name}))
	http.ServeContent(w, r, name, info.ModTime(), f)
}

func (a *API) download(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermDownload) {
		return
	}
	var paths []string
	for _, id := range strings.Split(r.URL.Query().Get("ids"), ",") {
		if id = strings.TrimSpace(id); id == "" {
			continue
		}
		p, err := c.sb.Resolve(id)
		if err != nil {
			fail(w, err)
			return
		}
		paths = append(paths, p)
	}
	if len(paths) == 0 {
		writeErr(w, http.StatusBadRequest, "invalid", "Nothing to download.")
		return
	}
	if len(paths) == 1 {
		if info, err := os.Stat(paths[0]); err == nil && !info.IsDir() {
			a.record(r, c, activity.FileDownload, paths[0], false, nil)
			a.serveFile(w, r, c, paths[0], true)
			return
		}
	}
	name := "lanova-" + strconv.Itoa(len(paths)) + "-items.zip"
	if len(paths) == 1 {
		name = filepath.Base(paths[0]) + ".zip"
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
	for _, p := range paths {
		a.record(r, c, activity.FileDownload, p, true, nil)
	}
	_ = files.WriteZip(w, c.sb, paths) // headers are sent; a broken stream simply ends the download
}

func (a *API) search(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermBrowse) {
		return
	}
	q := r.URL.Query()
	roots := c.sb.Roots()
	if q.Get("global") != "true" {
		if dir, err := resolveFolder(c, q.Get("folderId")); err != nil {
			fail(w, err)
			return
		} else if dir != "" {
			roots = []string{dir}
		}
	}
	limit, _ := strconv.Atoi(q.Get("limit"))
	var kinds []string
	if k := q.Get("kinds"); k != "" {
		kinds = strings.Split(k, ",")
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	items, _ := files.Search(ctx, c.sb, roots, q.Get("q"), files.SearchOptions{Kinds: kinds, Date: q.Get("date"), Limit: limit}, a.starredSet(r.Context(), c.user.ID))
	if items == nil {
		items = []files.Item{}
	}
	writeJSON(w, http.StatusOK, items)
}

func (a *API) recent(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermBrowse) {
		return
	}
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit <= 0 || limit > 200 {
		limit = 60
	}
	evs, err := a.Activity.ListFileEvents(r.Context(), c.user.ID, 500)
	if err != nil {
		fail(w, err)
		return
	}
	stars := a.starredSet(r.Context(), c.user.ID)
	seen := map[string]bool{}
	out := []files.Item{}
	for _, e := range evs {
		if len(out) >= limit || e.Path == "" || seen[e.Path] || e.IsDir {
			continue
		}
		seen[e.Path] = true
		if c.sb.Check(e.Path) != nil {
			continue
		}
		if it, err := files.Stat(c.sb, e.Path, stars); err == nil && it.Type == "file" {
			out = append(out, it)
		}
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *API) starred(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermBrowse) {
		return
	}
	stars := a.starredSet(r.Context(), c.user.ID)
	out := []files.Item{}
	for p := range stars {
		if c.sb.Check(p) != nil {
			continue
		}
		if it, err := files.Stat(c.sb, p, stars); err == nil {
			out = append(out, it)
		}
	}
	writeJSON(w, http.StatusOK, out)
}

// folderSummaryLimit bounds how long one folder summary may walk the disk.
const folderSummaryLimit = 2 * time.Minute

// folderSummary counts everything inside a folder (on request only, it can be slow): files,
// folders and total file size, recursively. Links are not followed; unreadable entries are
// counted in skipped. Stops when the client goes away or after folderSummaryLimit (partial).
func (a *API) folderSummary(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermBrowse) {
		return
	}
	dir, err := resolveFolder(c, r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	if dir == "" {
		writeErr(w, http.StatusBadRequest, "invalid", "Open a drive or folder first.")
		return
	}
	if fi, err := os.Stat(dir); err != nil {
		fail(w, err)
		return
	} else if !fi.IsDir() {
		writeErr(w, http.StatusBadRequest, "invalid", "This item is not a folder.")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), folderSummaryLimit)
	defer cancel()
	writeJSON(w, http.StatusOK, files.Summarize(ctx, dir))
}

// folderSizes: a folder's direct children with everything inside each, largest first, for the
// size map (docs/API.md "Folder sizes"). Same walk as the folder summary, but no time limit: a
// map of a whole drive is only useful when complete. It stops when the client goes away.
func (a *API) folderSizes(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermBrowse) {
		return
	}
	dir, err := resolveFolder(c, r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	if dir == "" {
		writeErr(w, http.StatusBadRequest, "invalid", "Open a drive or folder first.")
		return
	}
	if fi, err := os.Stat(dir); err != nil {
		fail(w, err)
		return
	} else if !fi.IsDir() {
		writeErr(w, http.StatusBadRequest, "invalid", "This item is not a folder.")
		return
	}
	// ?cached=true: a saved measurement (cached: true, measuredAt) when there is one.
	if r.URL.Query().Get("cached") == "true" {
		if s, at, ok := a.sizes.get(dir); ok {
			writeJSON(w, http.StatusOK, sizesJSON(s, at, true))
			return
		}
	}
	at := time.Now().UTC()
	s := files.Sizes(r.Context(), dir)
	for i := range s.Items {
		s.Items[i].ID = fsx.EncodeID(s.Items[i].Path)
	}
	if !s.Partial {
		a.sizes.put(dir, s, at)
	}
	writeJSON(w, http.StatusOK, sizesJSON(s, at, false))
}

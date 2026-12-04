package api

import (
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"lanova/desktop/internal/activity"
	"lanova/desktop/internal/auth"
	"lanova/desktop/internal/files"
	"lanova/desktop/internal/fsx"
)

// userActivity mirrors the web UI's UserActivity (docs/API.md).
type userActivity struct {
	ID        string         `json:"id"`
	Type      string         `json:"type"`
	ItemName  string         `json:"itemName"`
	ItemType  string         `json:"itemType"`
	Location  string         `json:"location"`
	Timestamp string         `json:"timestamp"`
	Device    string         `json:"device"`
	Details   map[string]any `json:"details,omitempty"`
	Undo      undoState      `json:"undo"`
}

type undoState struct {
	Available bool   `json:"available"`
	Reason    string `json:"reason,omitempty"` // irreversible | already_undone | changed | missing | not_owner | forbidden
}

var myType = map[string]string{
	activity.FileUpload: "upload", activity.FileDownload: "download", activity.FileRename: "rename", activity.FileMove: "move",
	activity.FileCopy: "copy", activity.FileCreate: "create_folder", activity.FileTrash: "trash", activity.FileDelete: "delete_permanent",
	activity.FileRestore: "restore", activity.FileEdit: "edit",
}

func str(m map[string]any, k string) string { s, _ := m[k].(string); return s }

func exists(p string) bool { _, err := os.Lstat(p); return err == nil }

// undoCheck decides whether an event can be undone right now (no side effects).
func (a *API) undoCheck(r *http.Request, c *reqCtx, e *activity.FileEntry) undoState {
	no := func(reason string) undoState { return undoState{Reason: reason} }
	if e.UserID != c.user.ID {
		return no("not_owner")
	}
	if undone, _ := e.Details["undone"].(bool); undone {
		return no("already_undone")
	}
	if _, isUndo := e.Details["undoOf"]; isUndo {
		return no("irreversible")
	}
	path, from := e.Path, str(e.Details, "fromPath")
	inScope := func(ps ...string) bool {
		for _, p := range ps {
			if p == "" || c.sb.Check(p) != nil {
				return false
			}
		}
		return true
	}
	switch e.Type {
	case activity.FileRename, activity.FileMove:
		perm := auth.PermRename
		if e.Type == activity.FileMove {
			perm = auth.PermMove
		}
		switch {
		case from == "":
			return no("irreversible") // recorded before undo support
		case !c.user.Can(perm):
			return no("forbidden")
		case !inScope(path, from):
			return no("forbidden")
		case !exists(path):
			return no("missing")
		case exists(from), !exists(filepath.Dir(from)):
			return no("changed")
		case fsx.CheckModify(path) != nil, fsx.CheckWriteInto(filepath.Dir(from)) != nil:
			return no("forbidden")
		}
		return undoState{Available: true}
	case activity.FileCopy, activity.FileUpload, activity.FileCreate:
		switch {
		case !c.user.Can(auth.PermTrash), !inScope(path), fsx.CheckModify(path) != nil:
			return no("forbidden")
		case !exists(path):
			return no("missing")
		}
		if e.Type == activity.FileCreate {
			if entries, err := os.ReadDir(path); err != nil || len(entries) > 0 {
				return no("changed") // only an empty new folder is removed
			}
		}
		return undoState{Available: true}
	case activity.FileTrash:
		tid := str(e.Details, "trashId")
		if tid == "" {
			return no("irreversible")
		}
		if !c.user.Can(auth.PermRestore) || !inScope(path) {
			return no("forbidden")
		}
		if _, err := a.Trash.Get(r.Context(), tid, c.user.ID); err != nil {
			return no("missing")
		}
		return undoState{Available: true}
	}
	return no("irreversible") // download, permanent delete, restore
}

func (a *API) myActivity(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	evs, err := a.Activity.ListFileEvents(r.Context(), c.user.ID, limit)
	if err != nil {
		fail(w, err)
		return
	}
	out := []userActivity{}
	for i := range evs {
		e := &evs[i]
		t, ok := myType[e.Type]
		if !ok || e.Path == "" {
			continue
		}
		if e.Details == nil {
			e.Details = map[string]any{}
		}
		ua := userActivity{
			ID: strconv.FormatInt(e.ID, 10), Type: t, ItemName: filepath.Base(e.Path), ItemType: "file",
			Location: files.DisplayLocation(c.sb, e.Path), Timestamp: e.At.UTC().Format(time.RFC3339),
			Undo: a.undoCheck(r, c, e),
		}
		if e.IsDir {
			ua.ItemType = "folder"
		}
		ua.Device, _ = e.Details["device"].(string)
		// Only display-safe details: names, never absolute paths.
		d := map[string]any{}
		for _, k := range []string{"from", "to", "undone"} {
			if v, ok := e.Details[k]; ok {
				d[k] = v
			}
		}
		if len(d) > 0 {
			ua.Details = d
		}
		out = append(out, ua)
	}
	writeJSON(w, http.StatusOK, out)
}

var errUndoConflict = errors.New("the item changed since this action")

func (a *API) undoActivity(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "Invalid activity id.")
		return
	}
	e, err := a.Activity.GetFileEvent(r.Context(), id, c.user.ID)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "Activity not found.")
		return
	}
	if st := a.undoCheck(r, c, e); !st.Available {
		writeJSON(w, http.StatusConflict, map[string]any{"message": "This action cannot be undone.", "code": "undo_unavailable", "reason": st.Reason})
		return
	}
	path, from := e.Path, str(e.Details, "fromPath")
	var newPath string
	switch e.Type {
	case activity.FileRename:
		if filepath.Dir(from) != filepath.Dir(path) {
			err = errUndoConflict
			break
		}
		newPath, err = files.Rename(c.sb, path, filepath.Base(from))
		if err == nil {
			a.moveStars(r.Context(), path, newPath)
		}
	case activity.FileMove:
		err = files.Move(path, from)
		newPath = from
		if err == nil {
			a.moveStars(r.Context(), path, from)
		}
	case activity.FileCopy, activity.FileUpload, activity.FileCreate:
		_, err = a.Trash.MoveID(r.Context(), c.user.ID, path)
		newPath = path
	case activity.FileTrash:
		var entry *files.Entry
		if entry, err = a.Trash.Get(r.Context(), str(e.Details, "trashId"), c.user.ID); err == nil {
			newPath, err = a.Trash.Restore(r.Context(), entry)
		}
	}
	if errors.Is(err, errUndoConflict) || (err != nil && files.IsNotFound(err)) {
		writeJSON(w, http.StatusConflict, map[string]any{"message": "The item changed since this action.", "code": "undo_conflict"})
		return
	}
	if err != nil {
		fail(w, err)
		return
	}
	e.Details["undone"] = true
	_ = a.Activity.SetDetails(r.Context(), e.ID, e.Details)
	inverse := map[string]string{activity.FileRename: activity.FileRename, activity.FileMove: activity.FileMove, activity.FileTrash: activity.FileRestore}[e.Type]
	if inverse == "" {
		inverse = activity.FileTrash
	}
	a.record(r, c, inverse, newPath, e.IsDir, map[string]any{"undoOf": e.ID})
	w.WriteHeader(http.StatusNoContent)
}

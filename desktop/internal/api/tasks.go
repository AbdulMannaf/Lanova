package api

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"lanova/desktop/internal/activity"
	"lanova/desktop/internal/auth"
	"lanova/desktop/internal/files"
	"lanova/desktop/internal/fsx"
)

// Background tasks (docs/API.md "Background tasks"): long file operations run
// on the host with progress; the browser polls them. In memory only.

const (
	taskSlots = 2
	// Finished tasks stay listed until the user clears them or the host stops; only the
	// oldest beyond this many per user are dropped, to bound memory.
	taskKeep = 500
)

var errCancelled = errors.New("cancelled")

type taskJSON struct {
	ID         string   `json:"id"`
	Type       string   `json:"type"`
	Status     string   `json:"status"`
	Name       string   `json:"name"`
	Processed  int64    `json:"processed"`
	Total      int64    `json:"total"`
	Unit       string   `json:"unit"`
	StartedAt  string   `json:"startedAt"`
	FinishedAt *string  `json:"finishedAt"`
	Error      *string  `json:"error"`
	ErrorCode  *string  `json:"errorCode"`
	ResultIDs  []string `json:"resultIds"`
}

type task struct {
	mu       sync.Mutex
	user     int64
	info     taskJSON
	ctx      context.Context
	cancel   context.CancelFunc
	finished time.Time
}

type taskRunner struct {
	mu    sync.Mutex
	tasks []*task
	slots chan struct{}
}

func newTaskRunner() *taskRunner { return &taskRunner{slots: make(chan struct{}, taskSlots)} }

func (t *task) snapshot() taskJSON {
	t.mu.Lock()
	defer t.mu.Unlock()
	out := t.info
	out.ResultIDs = append([]string{}, t.info.ResultIDs...)
	return out
}

func taskActive(s string) bool { return s == "queued" || s == "running" }

// progress hooks a task into the files package.
func (t *task) progress() *files.Progress {
	return &files.Progress{
		Add: func(n int64) {
			t.mu.Lock()
			t.info.Processed += n
			t.mu.Unlock()
		},
		Check: func() error {
			if t.ctx.Err() != nil {
				return errCancelled
			}
			return nil
		},
	}
}

func (t *task) setTotal(n int64) {
	t.mu.Lock()
	if n < 0 {
		t.info.Total += -n
	} else {
		t.info.Total = n
	}
	t.mu.Unlock()
}

func (t *task) end(status string, err error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if !taskActive(t.info.Status) {
		return
	}
	now := time.Now().UTC().Format(time.RFC3339)
	t.info.Status, t.info.FinishedAt, t.finished = status, &now, time.Now()
	if err != nil {
		code, msg := errorCode(err)
		t.info.Error, t.info.ErrorCode = &msg, &code
	}
	if status == "done" && t.info.Total > 0 {
		t.info.Processed = t.info.Total
	}
	t.cancel()
}

// errorCode maps an error to the task error codes of the contract.
func errorCode(err error) (string, string) {
	var oe *files.OpError
	var ce *files.ConflictError
	switch {
	case errors.Is(err, errCancelled), errors.Is(err, context.Canceled):
		return "cancelled", "The task was cancelled."
	case errors.As(err, &ce):
		return "conflict", ce.Error()
	case errors.As(err, &oe):
		if oe.Code == "invalid_move" {
			return "conflict", oe.Message
		}
		return oe.Code, oe.Message
	case errors.Is(err, fsx.ErrProtected):
		return "protected", err.Error()
	case errors.Is(err, fsx.ErrOutsideScope):
		return "outside_scope", err.Error()
	case files.IsNotFound(err):
		return "not_found", files.Describe(err)
	case files.IsPermission(err):
		return "os_denied", files.Describe(err)
	}
	return "internal", files.Describe(err)
}

// run executes fn as a task of the caller. fn reports progress through t.
func (a *API) runTask(c *reqCtx, typ, name, unit string, fn func(t *task) ([]string, error)) taskJSON {
	id := make([]byte, 12)
	_, _ = rand.Read(id)
	ctx, cancel := context.WithCancel(context.Background())
	t := &task{user: c.user.ID, ctx: ctx, cancel: cancel, info: taskJSON{ID: hex.EncodeToString(id), Type: typ, Status: "queued", Name: name, Unit: unit, StartedAt: time.Now().UTC().Format(time.RFC3339), ResultIDs: []string{}}}
	r := a.tasks
	r.mu.Lock()
	r.tasks = append(r.tasks, t)
	r.prune(c.user.ID)
	r.mu.Unlock()
	go func() {
		select {
		case r.slots <- struct{}{}:
		case <-ctx.Done():
			return
		}
		defer func() { <-r.slots }()
		defer func() {
			if p := recover(); p != nil {
				slog.Error("task crashed", "type", typ, "err", p)
				t.end("error", fmt.Errorf("the task failed unexpectedly"))
			}
		}()
		t.mu.Lock()
		if t.info.Status == "queued" {
			t.info.Status = "running"
		}
		t.mu.Unlock()
		ids, err := fn(t)
		t.mu.Lock()
		t.info.ResultIDs = append(t.info.ResultIDs, ids...)
		t.mu.Unlock()
		switch {
		case err == nil:
			t.end("done", nil)
		case errors.Is(err, errCancelled) || ctx.Err() != nil:
			t.end("cancelled", nil)
		default:
			t.end("error", err)
		}
	}()
	return t.snapshot()
}

// prune drops old finished tasks (r.mu held).
func (r *taskRunner) prune(user int64) {
	count := 0
	for i := len(r.tasks) - 1; i >= 0; i-- {
		t := r.tasks[i]
		t.mu.Lock()
		done := !taskActive(t.info.Status)
		t.mu.Unlock()
		if t.user == user {
			count++
		}
		if done && t.user == user && count > taskKeep {
			r.tasks = slices.Delete(r.tasks, i, i+1)
		}
	}
}

func (r *taskRunner) find(user int64, id string) *task {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, t := range r.tasks {
		if t.user == user && t.info.ID == id {
			return t
		}
	}
	return nil
}

// Shutdown cancels every active task (the server is stopping).
func (r *taskRunner) Shutdown() {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, t := range r.tasks {
		t.cancel()
	}
}

// ---------- HTTP ----------

type taskBody struct {
	Type                string                `json:"type"`
	IDs                 []string              `json:"ids"`
	ItemIDs             []string              `json:"itemIds"`
	ItemID              string                `json:"itemId"`
	DestinationFolderID *string               `json:"destinationFolderId"`
	Resolution          string                `json:"resolution"`
	Names               map[string]string     `json:"names"`
	Name                string                `json:"name"`
	Format              string                `json:"format"`
	Level               string                `json:"level"`
	Items               map[string]itemChoice `json:"items"`
}

func (a *API) startTask(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	var b taskBody
	if err := decode(r, &b); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid", "Invalid request.")
		return
	}
	switch b.Type {
	case "move", "copy":
		a.startTransfer(w, c, b)
	case "trash", "delete":
		a.startDelete(w, r, c, b)
	case "emptyTrash":
		a.startEmptyTrash(w, r, c)
	case "extract":
		a.startExtract(w, c, b)
	case "compress":
		a.startCompress(w, c, b)
	default:
		writeErr(w, http.StatusBadRequest, "invalid", "Unknown task type.")
	}
}

func (a *API) listTasks(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	a.tasks.mu.Lock()
	a.tasks.prune(c.user.ID)
	var mine []*task
	for i := len(a.tasks.tasks) - 1; i >= 0; i-- {
		if a.tasks.tasks[i].user == c.user.ID {
			mine = append(mine, a.tasks.tasks[i])
		}
	}
	a.tasks.mu.Unlock()
	out := []taskJSON{}
	for _, t := range mine {
		out = append(out, t.snapshot())
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *API) getTask(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	t := a.tasks.find(c.user.ID, r.PathValue("id"))
	if t == nil {
		writeErr(w, http.StatusNotFound, "not_found", "This task no longer exists.")
		return
	}
	writeJSON(w, http.StatusOK, t.snapshot())
}

func (a *API) cancelTask(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	t := a.tasks.find(c.user.ID, r.PathValue("id"))
	if t == nil {
		writeErr(w, http.StatusNotFound, "not_found", "This task no longer exists.")
		return
	}
	t.mu.Lock()
	active := taskActive(t.info.Status)
	t.mu.Unlock()
	if !active {
		writeErr(w, http.StatusConflict, "invalid_state", "The task has already finished.")
		return
	}
	t.cancel()
	t.end("cancelled", nil) // a queued task never starts; a running one stops at its next check
	writeJSON(w, http.StatusOK, t.snapshot())
}

func (a *API) deleteTask(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	t := a.tasks.find(c.user.ID, r.PathValue("id"))
	if t == nil {
		writeErr(w, http.StatusNotFound, "not_found", "This task no longer exists.")
		return
	}
	t.cancel()
	t.end("cancelled", nil)
	a.tasks.mu.Lock()
	a.tasks.tasks = slices.DeleteFunc(a.tasks.tasks, func(x *task) bool { return x == t })
	a.tasks.mu.Unlock()
	w.WriteHeader(http.StatusNoContent)
}

// recordCtx records activity for work done after the request has ended.
func (a *API) recordCtx(c *reqCtx, typ, path string, isDir bool, details map[string]any) {
	a.Activity.RecordEvent(context.Background(), activity.Event{Type: typ, UserID: c.user.ID, Actor: c.user.Name(), IP: c.ip, Device: c.device(), Path: path, IsDir: isDir, Details: details})
}

func itemsName(paths []string) string {
	if len(paths) == 1 {
		return filepath.Base(paths[0])
	}
	return fmt.Sprintf("%d items", len(paths))
}

func (a *API) startTransfer(w http.ResponseWriter, c *reqCtx, b taskBody) {
	mode := b.Type
	perm := auth.PermMove
	if mode == "copy" {
		perm = auth.PermCopy
	}
	if !need(w, c, perm) || len(b.ItemIDs) == 0 {
		if len(b.ItemIDs) == 0 {
			writeErr(w, http.StatusBadRequest, "invalid", "Invalid request.")
		}
		return
	}
	did := ""
	if b.DestinationFolderID != nil {
		did = *b.DestinationFolderID
	}
	dest, err := resolveFolder(c, did)
	if err != nil {
		fail(w, err)
		return
	}
	if dest == "" {
		writeErr(w, http.StatusForbidden, "read_only", "Items cannot be placed at the top level. Choose a drive or folder.")
		return
	}
	var srcs []string
	for _, id := range b.ItemIDs {
		p, err := c.sb.Resolve(id)
		if err != nil {
			fail(w, err)
			return
		}
		if mode == "move" {
			if err := fsx.CheckModify(p); err != nil {
				fail(w, err)
				return
			}
		}
		srcs = append(srcs, p)
	}
	choices, replaces, err := transferChoices(c, b.Items)
	if err != nil {
		fail(w, err)
		return
	}
	if (b.Resolution == "replace" || replaces) && !c.user.Can(auth.PermTrash) {
		need(w, c, auth.PermTrash)
		return
	}
	names, err := transferNames(c, b.Resolution, b.Names)
	if err != nil {
		fail(w, err)
		return
	}
	if err := fsx.CheckWriteInto(dest); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusAccepted, a.runTask(c, mode, itemsName(srcs), "bytes", func(t *task) ([]string, error) {
		t.setTotal(files.TreeSize(srcs))
		done, err := files.TransferC(c.sb, srcs, dest, mode, b.Resolution, names, choices, func(p string) error {
			return a.Trash.Move(context.Background(), c.user.ID, p)
		}, t.progress())
		typ := activity.FileMove
		if mode == "copy" {
			typ = activity.FileCopy
		}
		var ids []string
		for _, pr := range done {
			if mode == "move" {
				a.moveStars(context.Background(), pr.From, pr.To)
			}
			info, _ := os.Stat(pr.To)
			a.recordCtx(c, typ, pr.To, info != nil && info.IsDir(), map[string]any{"to": filepath.Base(dest), "fromPath": pr.From})
			ids = append(ids, fsx.EncodeID(pr.To))
		}
		return ids, err
	}))
}

func (a *API) startDelete(w http.ResponseWriter, r *http.Request, c *reqCtx, b taskBody) {
	permanent := b.Type == "delete"
	perm := auth.PermTrash
	if permanent {
		perm = auth.PermDeletePermanent
	}
	if !need(w, c, perm) {
		return
	}
	if len(b.IDs) == 0 {
		writeErr(w, http.StatusBadRequest, "invalid", "Invalid request.")
		return
	}
	// Validate the whole selection before anything changes, like POST /files/delete.
	var trashed []*files.Entry
	var paths []string
	for _, id := range b.IDs {
		if strings.HasPrefix(id, "t") {
			if !permanent {
				writeErr(w, http.StatusBadRequest, "invalid", "This item is already in the trash.")
				return
			}
			e, err := a.Trash.Get(r.Context(), id, a.trashOwner(c))
			if err != nil {
				fail(w, err)
				return
			}
			trashed = append(trashed, e)
			continue
		}
		p, err := a.resolveAll(c, []string{id})
		if err != nil {
			fail(w, err)
			return
		}
		for _, x := range p {
			if err := fsx.CheckModify(x); err != nil {
				fail(w, err)
				return
			}
		}
		paths = append(paths, p...)
	}
	name := itemsName(append(append([]string{}, paths...), make([]string, len(trashed))...))
	if len(paths) == 0 && len(trashed) == 1 {
		name = trashed[0].Name
	}
	writeJSON(w, http.StatusAccepted, a.runTask(c, b.Type, name, "items", func(t *task) ([]string, error) {
		t.setTotal(int64(len(paths) + len(trashed)))
		pr := t.progress()
		for _, e := range trashed {
			if err := pr.Check(); err != nil {
				return nil, err
			}
			if err := a.Trash.Delete(context.Background(), e); err != nil {
				return nil, err
			}
			a.recordCtx(c, activity.FileDelete, e.OriginalPath, e.IsDir, nil)
			pr.Add(1)
		}
		for _, p := range paths {
			if err := pr.Check(); err != nil {
				return nil, err
			}
			info, err := os.Lstat(p)
			if err != nil {
				return nil, err
			}
			if permanent {
				if err := os.RemoveAll(p); err != nil {
					return nil, err
				}
				a.recordCtx(c, activity.FileDelete, p, info.IsDir(), nil)
			} else {
				tid, err := a.Trash.MoveID(context.Background(), c.user.ID, p)
				if err != nil {
					return nil, err
				}
				a.recordCtx(c, activity.FileTrash, p, info.IsDir(), map[string]any{"trashId": tid})
			}
			_, _ = a.DB.ExecContext(context.Background(), `DELETE FROM stars WHERE path = ?`, p)
			pr.Add(1)
		}
		return nil, nil
	}))
}

func (a *API) startEmptyTrash(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermDeletePermanent) {
		return
	}
	owner := a.trashOwner(c)
	writeJSON(w, http.StatusAccepted, a.runTask(c, "emptyTrash", "Trash", "items", func(t *task) ([]string, error) {
		list, err := a.Trash.List(context.Background(), owner)
		if err != nil {
			return nil, err
		}
		var mine []files.Entry
		for _, e := range list {
			if c.sb.Check(e.OriginalPath) == nil {
				mine = append(mine, e)
			}
		}
		t.setTotal(int64(len(mine)))
		pr := t.progress()
		for i := range mine {
			if err := pr.Check(); err != nil {
				return nil, err
			}
			if err := a.Trash.Delete(context.Background(), &mine[i]); err != nil {
				return nil, err
			}
			a.recordCtx(c, activity.FileDelete, mine[i].OriginalPath, mine[i].IsDir, nil)
			pr.Add(1)
		}
		return nil, nil
	}))
}

func (a *API) destOr(c *reqCtx, id *string, fallback string) (string, error) {
	if id == nil || *id == "" {
		return fallback, nil
	}
	d, err := resolveFolder(c, *id)
	if err == nil && d == "" {
		err = &files.OpError{Code: "read_only", Message: "Choose a drive or folder."}
	}
	return d, err
}

func (a *API) startExtract(w http.ResponseWriter, c *reqCtx, b taskBody) {
	if !need(w, c, auth.PermExtract) {
		return
	}
	src, err := c.sb.Resolve(b.ItemID)
	if err != nil {
		fail(w, err)
		return
	}
	if info, err := os.Stat(src); err != nil || info.IsDir() {
		writeErr(w, http.StatusBadRequest, "unsupported_archive", "Choose an archive file.")
		return
	}
	if files.ArchiveKind(filepath.Base(src)) == "" {
		writeErr(w, http.StatusBadRequest, "unsupported_archive", "This type of archive cannot be extracted.")
		return
	}
	dest, err := a.destOr(c, b.DestinationFolderID, filepath.Dir(src))
	if err != nil {
		fail(w, err)
		return
	}
	if err := c.sb.Check(dest); err != nil {
		fail(w, err)
		return
	}
	if err := fsx.CheckWriteInto(dest); err != nil {
		fail(w, err)
		return
	}
	chosen := ""
	if b.Name != "" {
		if !fsx.ValidName(b.Name) {
			writeErr(w, http.StatusBadRequest, "invalid_name", fmt.Sprintf("%q is not a valid name", b.Name))
			return
		}
		chosen = filepath.Join(dest, b.Name)
		if err := c.sb.Check(chosen); err != nil {
			fail(w, err)
			return
		}
		if _, err := os.Lstat(chosen); err == nil {
			fail(w, &files.ConflictError{Conflicts: []files.Conflict{{ItemID: fsx.EncodeID(src), Name: b.Name, ExistingID: fsx.EncodeID(chosen)}}})
			return
		}
	}
	writeJSON(w, http.StatusAccepted, a.runTask(c, "extract", filepath.Base(src), "bytes", func(t *task) ([]string, error) {
		target := chosen
		if target == "" {
			target = filepath.Join(dest, files.ArchiveFolderName(filepath.Base(src)))
			if _, err := os.Lstat(target); err == nil {
				target = files.UniqueName(target)
			}
		}
		if err := files.Extract(src, target, t.progress(), t.setTotal); err != nil {
			if !errors.Is(err, os.ErrExist) {
				_ = os.RemoveAll(target) // nothing half-extracted is left behind
			}
			return nil, err
		}
		a.recordCtx(c, activity.FileCreate, target, true, map[string]any{"extractedFrom": filepath.Base(src)})
		return []string{fsx.EncodeID(target)}, nil
	}))
}

func (a *API) startCompress(w http.ResponseWriter, c *reqCtx, b taskBody) {
	if !need(w, c, auth.PermArchive) {
		return
	}
	if len(b.ItemIDs) == 0 {
		writeErr(w, http.StatusBadRequest, "invalid", "Invalid request.")
		return
	}
	var srcs []string
	for _, id := range b.ItemIDs {
		p, err := c.sb.Resolve(id)
		if err != nil {
			fail(w, err)
			return
		}
		srcs = append(srcs, p)
	}
	name := strings.TrimSpace(b.Name)
	if name == "" {
		name = itemsName(srcs)
	}
	format := b.Format
	if format == "" {
		format = files.FormatZip
	}
	ext := files.FormatExt(format)
	if ext == "" {
		writeErr(w, http.StatusBadRequest, "invalid", "Unsupported archive format.")
		return
	}
	if _, ok := files.FlateLevel(b.Level); !ok {
		writeErr(w, http.StatusBadRequest, "invalid", "Unsupported compression level.")
		return
	}
	if !strings.HasSuffix(strings.ToLower(name), ext) {
		name += ext
	}
	if strings.ContainsAny(name, `/\:*?"<>|`) || strings.HasPrefix(name, ".") {
		writeErr(w, http.StatusBadRequest, "invalid_name", "This name is not allowed.")
		return
	}
	dest, err := a.destOr(c, b.DestinationFolderID, filepath.Dir(srcs[0]))
	if err != nil {
		fail(w, err)
		return
	}
	if err := c.sb.Check(dest); err != nil {
		fail(w, err)
		return
	}
	if err := fsx.CheckWriteInto(dest); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusAccepted, a.runTask(c, "compress", name, "bytes", func(t *task) ([]string, error) {
		t.setTotal(files.TreeSize(srcs))
		target := filepath.Join(dest, name)
		if _, err := os.Lstat(target); err == nil {
			target = files.UniqueName(target)
		}
		if err := files.Compress(srcs, target, format, b.Level, t.progress()); err != nil {
			return nil, err
		}
		a.recordCtx(c, activity.FileUpload, target, false, map[string]any{"compressed": len(srcs)})
		return []string{fsx.EncodeID(target)}, nil
	}))
}

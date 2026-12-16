package api

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"
	"sync"
	"time"

	"lanova/desktop/internal/activity"
	"lanova/desktop/internal/auth"
	"lanova/desktop/internal/files"
	"lanova/desktop/internal/fsx"
)

// Chunked uploads (docs/API.md "Chunked uploads"). Chunks are appended to a
// hidden staging file in the target folder; completing renames it into place.

const (
	uploadChunkSize = 8 << 20
	uploadIdle      = 24 * time.Hour // long enough to continue after the browser was closed
	uploadKeepDone  = 10 * time.Minute
	uploadMaxBatch  = 10000
)

// uploadView is the JSON UploadSession.
type uploadView struct {
	ID       string      `json:"id"`
	Name     string      `json:"name"`
	Size     int64       `json:"size"`
	Received int64       `json:"received"`
	State    string      `json:"state"` // uploading | finalizing | done | failed
	Final    int64       `json:"finalized"`
	Item     *files.Item `json:"item,omitempty"`
	Code     string      `json:"code,omitempty"`
	Message  string      `json:"message,omitempty"`
}

type uploadSession struct {
	mu sync.Mutex
	uploadView

	userID  int64
	dir     string
	volume  string
	staged  string
	touched time.Time
	busy    bool
	// replace: a file already at the target is moved to Trash instead of keeping both.
	replace bool
}

func (s *uploadSession) view() uploadView { return s.uploadView }

type uploadStore struct {
	mu   sync.Mutex
	byID map[string]*uploadSession
}

func newUploadStore() *uploadStore { return &uploadStore{byID: map[string]*uploadSession{}} }

// prune drops idle and long-finished sessions and their staged data. Caller holds mu.
func (u *uploadStore) prune(now time.Time) {
	for id, s := range u.byID {
		s.mu.Lock()
		open := s.State == "uploading" || s.State == "finalizing"
		expired := (open && !s.busy && now.Sub(s.touched) > uploadIdle) || (!open && now.Sub(s.touched) > uploadKeepDone)
		if expired {
			if s.staged != "" {
				os.Remove(s.staged)
			}
			delete(u.byID, id)
		}
		s.mu.Unlock()
	}
}

// reserved is the number of bytes still expected by open sessions on a volume. Caller holds mu.
func (u *uploadStore) reserved(volume string) int64 {
	var n int64
	for _, s := range u.byID {
		s.mu.Lock()
		if s.volume == volume && s.State == "uploading" {
			n += s.Size - s.Received
		}
		s.mu.Unlock()
	}
	return n
}

// Shutdown removes all staged data (the host is stopping).
func (u *uploadStore) Shutdown() {
	u.mu.Lock()
	defer u.mu.Unlock()
	for id, s := range u.byID {
		if s.staged != "" {
			os.Remove(s.staged)
		}
		delete(u.byID, id)
	}
}

func (u *uploadStore) get(id string, c *reqCtx) *uploadSession {
	u.mu.Lock()
	defer u.mu.Unlock()
	u.prune(time.Now())
	s := u.byID[id]
	if s == nil || s.userID != c.user.ID {
		return nil
	}
	return s
}

func newUploadID() string {
	b := make([]byte, 12)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func (a *API) createUploads(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermUpload) {
		return
	}
	var body struct {
		ParentID string `json:"parentId"`
		Files    []struct {
			Name    string `json:"name"`
			Size    int64  `json:"size"`
			Replace bool   `json:"replace"`
		} `json:"files"`
	}
	if err := decode(r, &body); err != nil || len(body.Files) == 0 || len(body.Files) > uploadMaxBatch {
		writeErr(w, http.StatusBadRequest, "invalid", "Invalid request.")
		return
	}
	dir, err := resolveFolder(c, body.ParentID)
	if err != nil {
		fail(w, err)
		return
	}
	if dir == "" {
		writeErr(w, http.StatusForbidden, "read_only", "Files cannot be uploaded to the top level. Open a drive or folder first.")
		return
	}
	max := a.MaxUploadBytes()
	var total int64
	for _, f := range body.Files {
		if f.Replace && !need(w, c, auth.PermTrash) {
			return
		}
		if f.Size < 0 {
			writeErr(w, http.StatusBadRequest, "invalid", "Invalid file size.")
			return
		}
		if _, err := files.UploadTarget(c.sb, dir, f.Name); err != nil {
			fail(w, err)
			return
		}
		if max > 0 && f.Size > max {
			writeErr(w, http.StatusRequestEntityTooLarge, "too_large", fmt.Sprintf("%q is larger than the allowed upload size.", f.Name))
			return
		}
		total += f.Size
	}
	vol, _ := fsx.VolumeFor(dir, fsx.Volumes())
	a.uploads.mu.Lock()
	defer a.uploads.mu.Unlock()
	now := time.Now()
	a.uploads.prune(now)
	if free, ok := files.FreeSpace(dir); ok {
		avail := int64(free) - a.uploads.reserved(vol.MountPath)
		if avail < 0 {
			avail = 0
		}
		if total > avail {
			writeJSON(w, http.StatusInsufficientStorage, map[string]any{
				"code": "insufficient_storage", "requiredBytes": total, "availableBytes": avail,
				"message": "There is not enough free space on the host for these files.",
			})
			return
		}
	}
	out := make([]uploadView, 0, len(body.Files))
	for _, f := range body.Files {
		s := &uploadSession{uploadView: uploadView{ID: newUploadID(), Name: f.Name, Size: f.Size, State: "uploading"}, userID: c.user.ID, dir: dir, volume: vol.MountPath, touched: now, replace: f.Replace}
		a.uploads.byID[s.ID] = s
		out = append(out, s.view())
	}
	writeJSON(w, http.StatusCreated, map[string]any{"chunkSize": uploadChunkSize, "uploads": out})
}

func (a *API) getUpload(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	s := a.uploads.get(r.PathValue("id"), c)
	if s == nil {
		writeErr(w, http.StatusNotFound, "not_found", "This upload no longer exists.")
		return
	}
	s.mu.Lock()
	v := s.view()
	s.mu.Unlock()
	writeJSON(w, http.StatusOK, v)
}

func (a *API) putUploadChunk(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	// A rejected chunk is still read (and discarded), otherwise browsers can wait for the
	// rest of the request to be accepted and never see the error.
	drained := false
	defer func() {
		if !drained {
			io.Copy(io.Discard, io.LimitReader(r.Body, uploadChunkSize+1))
		}
	}()
	if !need(w, c, auth.PermUpload) {
		return
	}
	s := a.uploads.get(r.PathValue("id"), c)
	if s == nil {
		writeErr(w, http.StatusNotFound, "not_found", "This upload no longer exists.")
		return
	}
	offset, err := strconv.ParseInt(r.URL.Query().Get("offset"), 10, 64)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid", "Missing offset.")
		return
	}
	s.mu.Lock()
	if s.State != "uploading" || s.busy {
		s.mu.Unlock()
		writeJSON(w, http.StatusConflict, map[string]any{"code": "offset_mismatch", "message": "This upload is not accepting data.", "received": s.Received})
		return
	}
	if offset != s.Received {
		rec := s.Received
		s.mu.Unlock()
		writeJSON(w, http.StatusConflict, map[string]any{"code": "offset_mismatch", "message": "Unexpected offset.", "received": rec})
		return
	}
	if s.staged == "" {
		if err := os.MkdirAll(s.dir, 0o755); err != nil {
			s.mu.Unlock()
			fail(w, err)
			return
		}
		f, err := os.CreateTemp(s.dir, files.UploadStagingPrefix+"*")
		if err != nil {
			s.mu.Unlock()
			fail(w, err)
			return
		}
		f.Close()
		s.staged = f.Name()
	}
	s.busy = true
	staged, left := s.staged, s.Size-s.Received
	s.mu.Unlock()

	limit := int64(uploadChunkSize)
	if left < limit {
		limit = left
	}
	n, werr := appendChunk(staged, offset, io.LimitReader(r.Body, limit+1), limit)
	drained = werr == nil

	s.mu.Lock()
	s.busy = false
	s.Received += n
	s.touched = time.Now()
	if s.State == "cancelled" {
		os.Remove(s.staged)
	}
	v := s.view()
	s.mu.Unlock()
	switch {
	case errors.Is(werr, errChunkTooLarge):
		writeErr(w, http.StatusBadRequest, "invalid", "The chunk is larger than allowed or past the end of the file.")
	case werr != nil:
		fail(w, werr)
	default:
		writeJSON(w, http.StatusOK, v)
	}
}

var errChunkTooLarge = errors.New("chunk too large")

// appendChunk writes at most limit bytes from src at offset; more data is an error.
func appendChunk(path string, offset int64, src io.Reader, limit int64) (int64, error) {
	f, err := os.OpenFile(path, os.O_WRONLY, 0)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	if _, err := f.Seek(offset, io.SeekStart); err != nil {
		return 0, err
	}
	n, err := io.Copy(f, io.LimitReader(src, limit))
	if err != nil {
		return n, err
	}
	var one [1]byte
	if m, _ := src.Read(one[:]); m > 0 {
		return n, errChunkTooLarge
	}
	return n, f.Sync()
}

func (a *API) completeUpload(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !need(w, c, auth.PermUpload) {
		return
	}
	s := a.uploads.get(r.PathValue("id"), c)
	if s == nil {
		writeErr(w, http.StatusNotFound, "not_found", "This upload no longer exists.")
		return
	}
	s.mu.Lock()
	if s.State != "uploading" || s.busy || s.Received != s.Size {
		v := s.view()
		s.mu.Unlock()
		if v.State == "done" {
			writeJSON(w, http.StatusOK, v)
			return
		}
		writeErr(w, http.StatusConflict, "incomplete", "The upload is not complete yet.")
		return
	}
	if s.staged == "" { // empty file
		f, err := os.CreateTemp(s.dir, files.UploadStagingPrefix+"*")
		if err != nil {
			s.mu.Unlock()
			fail(w, err)
			return
		}
		f.Close()
		s.staged = f.Name()
	}
	s.State = "finalizing"
	s.busy = true
	staged := s.staged
	s.mu.Unlock()

	var replace func(string) error
	if s.replace {
		replace = func(p string) error { return a.Trash.Move(r.Context(), c.user.ID, p) } // stays recoverable
	}
	path, err := files.PlaceUpload(c.sb, s.dir, s.Name, staged, replace)
	var item files.Item
	if err == nil {
		item, err = files.Stat(c.sb, path, nil)
		if err == nil && item.Size != s.Size {
			err = &files.OpError{Code: "incomplete", Message: "the stored file does not have the expected size"}
		}
	}
	s.mu.Lock()
	s.busy = false
	s.staged = ""
	s.touched = time.Now()
	if err != nil {
		s.State, s.Code, s.Message = "failed", "upload_failed", files.Describe(err)
		var oe *files.OpError
		if errors.As(err, &oe) {
			s.Code, s.Message = oe.Code, oe.Message
		}
	} else {
		s.State, s.Final, s.Item = "done", s.Size, &item
	}
	v := s.view()
	s.mu.Unlock()
	if err != nil {
		fail(w, err)
		return
	}
	a.record(r, c, activity.FileUpload, path, false, nil)
	writeJSON(w, http.StatusOK, v)
}

func (a *API) cancelUpload(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	s := a.uploads.get(r.PathValue("id"), c)
	if s != nil {
		a.uploads.mu.Lock()
		s.mu.Lock()
		if s.State == "uploading" {
			s.State = "cancelled"
			if s.staged != "" && !s.busy {
				os.Remove(s.staged)
			}
			delete(a.uploads.byID, s.ID)
		}
		s.mu.Unlock()
		a.uploads.mu.Unlock()
	}
	w.WriteHeader(http.StatusNoContent)
}

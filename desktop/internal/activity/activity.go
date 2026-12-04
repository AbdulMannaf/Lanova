// Package activity records the user-visible activity history in the database.
package activity

import (
	"context"
	"database/sql"
	"encoding/json"
	"log/slog"
	"time"

	"lanova/desktop/internal/db"
	"lanova/desktop/internal/logs"
)

// Stable event types. Display text is derived in the UI, never from these ids.
const (
	AppStart     = "app.start"
	AppStop      = "app.stop"
	ServerStart  = "server.start"
	ServerStop   = "server.stop"
	ServerError  = "server.error"
	ConfigChange = "config.change"
	DBBackup     = "db.backup"
	DBError      = "db.error"
	DBMigrate    = "db.migrate"
	DBRestore    = "db.restore"
)

type Entry struct {
	ID      int64          `json:"id"`
	At      time.Time      `json:"at"`
	Type    string         `json:"type"`
	UserID  *int64         `json:"userId,omitempty"`
	Actor   string         `json:"actor"`
	Message string         `json:"message"`
	Details map[string]any `json:"details,omitempty"`
}

type Recorder struct{ db *db.DB }

func New(d *db.DB) *Recorder { return &Recorder{db: d} }

// Record stores an entry. Sensitive detail keys are dropped. Failures are
// logged, never returned: activity history must not break the operation itself.
func (r *Recorder) Record(ctx context.Context, typ, actor, message string, details map[string]any) {
	clean := map[string]any{}
	for k, v := range details {
		if !logs.IsSensitive(k) {
			clean[k] = v
		}
	}
	b, _ := json.Marshal(clean)
	_, err := r.db.ExecContext(ctx, `INSERT INTO activity (at, type, actor, message, details, item_path) VALUES (?, ?, ?, ?, ?, '')`,
		time.Now().UTC().Format(time.RFC3339Nano), typ, actor, message, string(b))
	if err != nil {
		slog.Error("record activity failed", "type", typ, "err", err)
	}
}

// List returns the newest entries first.
func (r *Recorder) List(ctx context.Context, limit int) ([]Entry, error) {
	if limit <= 0 || limit > 1000 {
		limit = 100
	}
	rows, err := r.db.QueryContext(ctx, `SELECT id, at, type, user_id, actor, message, details FROM activity ORDER BY id DESC LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Entry
	for rows.Next() {
		var e Entry
		var at, details string
		var uid sql.NullInt64
		if err := rows.Scan(&e.ID, &at, &e.Type, &uid, &e.Actor, &e.Message, &details); err != nil {
			return nil, err
		}
		e.At, _ = time.Parse(time.RFC3339Nano, at)
		if uid.Valid {
			e.UserID = &uid.Int64
		}
		_ = json.Unmarshal([]byte(details), &e.Details)
		out = append(out, e)
	}
	return out, rows.Err()
}

// File operation types (stable ids). The web UI maps them to its Activity types.
const (
	FileUpload   = "file.upload"
	FileDownload = "file.download"
	FileRename   = "file.rename"
	FileMove     = "file.move"
	FileCopy     = "file.copy"
	FileCreate   = "file.create_folder"
	FileTrash    = "file.delete"
	FileDelete   = "file.delete_permanent"
	FileRestore  = "file.restore"
	FileEdit     = "file.edit"
	AuthLogin    = "auth.login"
	AuthLogout   = "auth.logout"
	AuthFailed   = "auth.failed"
	DeviceAction = "device.change"
)

// Event is a user action on a file or the account.
type Event struct {
	Type    string
	UserID  int64
	Actor   string
	IP      string
	Device  string
	Path    string
	IsDir   bool
	Message string
	Details map[string]any
}

// RecordEvent stores a user event (never secrets: sensitive keys are dropped).
func (r *Recorder) RecordEvent(ctx context.Context, e Event) {
	clean := map[string]any{}
	for k, v := range e.Details {
		if !logs.IsSensitive(k) {
			clean[k] = v
		}
	}
	if e.Device != "" {
		clean["device"] = e.Device
	}
	b, _ := json.Marshal(clean)
	var uid any
	if e.UserID > 0 {
		uid = e.UserID
	}
	_, err := r.db.ExecContext(ctx, `INSERT INTO activity (at, type, user_id, actor, message, details, item_path, item_is_dir, ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		time.Now().UTC().Format(time.RFC3339Nano), e.Type, uid, e.Actor, e.Message, string(b), e.Path, e.IsDir, e.IP)
	if err != nil {
		slog.Error("record activity failed", "type", e.Type, "err", err)
	}
}

// FileEntry is a file activity row for the web UI.
type FileEntry struct {
	ID      int64
	At      time.Time
	Type    string
	UserID  int64
	Actor   string
	Path    string
	IsDir   bool
	Details map[string]any
}

// ListFileEvents returns file events, newest first (userID 0 = everyone).
func (r *Recorder) ListFileEvents(ctx context.Context, userID int64, limit int) ([]FileEntry, error) {
	if limit <= 0 || limit > 1000 {
		limit = 100
	}
	q := `SELECT id, at, type, COALESCE(user_id, 0), actor, item_path, item_is_dir, details FROM activity WHERE type LIKE 'file.%'`
	args := []any{}
	if userID > 0 {
		q += ` AND user_id = ?`
		args = append(args, userID)
	}
	args = append(args, limit)
	rows, err := r.db.QueryContext(ctx, q+` ORDER BY id DESC LIMIT ?`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []FileEntry
	for rows.Next() {
		var e FileEntry
		var at, details string
		if err := rows.Scan(&e.ID, &at, &e.Type, &e.UserID, &e.Actor, &e.Path, &e.IsDir, &details); err != nil {
			return nil, err
		}
		e.At, _ = time.Parse(time.RFC3339Nano, at)
		_ = json.Unmarshal([]byte(details), &e.Details)
		out = append(out, e)
	}
	return out, rows.Err()
}

// GetFileEvent returns one file event owned by userID.
func (r *Recorder) GetFileEvent(ctx context.Context, id, userID int64) (*FileEntry, error) {
	var e FileEntry
	var at, details string
	err := r.db.QueryRowContext(ctx, `SELECT id, at, type, COALESCE(user_id, 0), actor, item_path, item_is_dir, details FROM activity WHERE id = ? AND type LIKE 'file.%'`, id).
		Scan(&e.ID, &at, &e.Type, &e.UserID, &e.Actor, &e.Path, &e.IsDir, &details)
	if err != nil {
		return nil, err
	}
	e.At, _ = time.Parse(time.RFC3339Nano, at)
	_ = json.Unmarshal([]byte(details), &e.Details)
	if e.Details == nil {
		e.Details = map[string]any{}
	}
	return &e, nil
}

// SetDetails replaces the details of an event (e.g. to mark it undone).
func (r *Recorder) SetDetails(ctx context.Context, id int64, details map[string]any) error {
	b, _ := json.Marshal(details)
	_, err := r.db.ExecContext(ctx, `UPDATE activity SET details = ? WHERE id = ?`, string(b), id)
	return err
}

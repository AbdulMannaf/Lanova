package files

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"lanova/desktop/internal/db"
	"lanova/desktop/internal/fsx"
)

// Trash is Lanova's application-managed trash (ADR-16). Items are renamed into
// a trash folder on the same volume (fast, no copy): the app data folder when
// it is on that volume, otherwise <volume>/.lanova-trash. Native Recycle
// Bin / freedesktop Trash support is a later, optional method.
type Trash struct {
	db      *db.DB
	dataDir string
}

func NewTrash(d *db.DB, dataDir string) *Trash { return &Trash{db: d, dataDir: dataDir} }

// ErrTrashUnavailable: no trash folder could be used on that volume (read-only media…).
var ErrTrashUnavailable = &OpError{Code: "trash_unavailable", Message: "this location does not support the trash; delete permanently instead"}

// TrashID prefixes trash row ids so they never collide with path ids.
func TrashID(row int64) string { return "t" + strconv.FormatInt(row, 10) }

func parseTrashID(id string) (int64, error) {
	if !strings.HasPrefix(id, "t") {
		return 0, fsx.ErrInvalidID
	}
	n, err := strconv.ParseInt(id[1:], 10, 64)
	if err != nil {
		return 0, fsx.ErrInvalidID // also items inside a trashed folder ("t5.<rel>")
	}
	return n, nil
}

func (t *Trash) candidates(path string) []string {
	vols := fsx.Volumes()
	var out []string
	appTrash := filepath.Join(t.dataDir, "trash")
	vItem, okItem := fsx.VolumeFor(path, vols)
	vData, okData := fsx.VolumeFor(t.dataDir, vols)
	if okItem && okData && vItem.MountPath == vData.MountPath {
		out = append(out, appTrash)
	}
	if okItem {
		out = append(out, filepath.Join(vItem.MountPath, TrashDirName))
	}
	return out
}

// Move puts path into the trash and records it. userID 0 = system.
func (t *Trash) Move(ctx context.Context, userID int64, path string) error {
	_, err := t.MoveID(ctx, userID, path)
	return err
}

// MoveID trashes path and returns the trash id ("t<n>") for undo.
func (t *Trash) MoveID(ctx context.Context, userID int64, path string) (string, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return "", err
	}
	size := int64(0)
	if !info.IsDir() {
		size = info.Size()
	}
	rnd := make([]byte, 8)
	_, _ = rand.Read(rnd)
	slot := hex.EncodeToString(rnd)
	for _, dir := range t.candidates(path) {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			continue
		}
		markHidden(dir)
		dst := filepath.Join(dir, slot)
		if err := os.Rename(path, dst); err != nil {
			continue
		}
		var uid any
		if userID > 0 {
			uid = userID
		}
		row, err := db.InsertID(ctx, t.db, `INSERT INTO trash (user_id, original_path, trash_path, name, is_dir, size, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
			uid, path, dst, filepath.Base(path), info.IsDir(), size, time.Now().UTC().Format(time.RFC3339))
		if err != nil {
			_ = os.Rename(dst, path) // keep the filesystem and the index consistent
			return "", err
		}
		return TrashID(row), nil
	}
	return "", ErrTrashUnavailable
}

// Entry is one trashed item.
type Entry struct {
	Row          int64
	UserID       int64
	OriginalPath string
	TrashPath    string
	Name         string
	IsDir        bool
	Size         int64
	DeletedAt    string
}

// List returns trashed items (all users when userID is 0).
func (t *Trash) List(ctx context.Context, userID int64) ([]Entry, error) {
	q := `SELECT id, COALESCE(user_id, 0), original_path, trash_path, name, is_dir, size, deleted_at FROM trash`
	var args []any
	if userID > 0 {
		q += ` WHERE user_id = ?`
		args = append(args, userID)
	}
	rows, err := t.db.QueryContext(ctx, q+` ORDER BY deleted_at DESC`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Entry
	for rows.Next() {
		var e Entry
		if err := rows.Scan(&e.Row, &e.UserID, &e.OriginalPath, &e.TrashPath, &e.Name, &e.IsDir, &e.Size, &e.DeletedAt); err != nil {
			return nil, err
		}
		if _, err := os.Lstat(e.TrashPath); err != nil { // removed outside Lanova
			_, _ = t.db.ExecContext(ctx, `DELETE FROM trash WHERE id = ?`, e.Row)
			continue
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// Get returns one entry, enforcing ownership (userID 0 = any).
func (t *Trash) Get(ctx context.Context, id string, userID int64) (*Entry, error) {
	row, err := parseTrashID(id)
	if err != nil {
		return nil, err
	}
	var e Entry
	err = t.db.QueryRowContext(ctx, `SELECT id, COALESCE(user_id, 0), original_path, trash_path, name, is_dir, size, deleted_at FROM trash WHERE id = ?`, row).
		Scan(&e.Row, &e.UserID, &e.OriginalPath, &e.TrashPath, &e.Name, &e.IsDir, &e.Size, &e.DeletedAt)
	if errors.Is(err, sql.ErrNoRows) || (userID > 0 && e.UserID != userID) {
		return nil, os.ErrNotExist
	}
	return &e, err
}

// Restore moves an item back. If its name is taken, "name (2)" is used; a
// missing parent folder is recreated. Returns the restored path.
func (t *Trash) Restore(ctx context.Context, e *Entry) (string, error) {
	target := e.OriginalPath
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return "", err
	}
	if _, err := os.Lstat(target); err == nil {
		target = UniqueName(target)
	}
	if err := Move(e.TrashPath, target); err != nil {
		return "", err
	}
	_, err := t.db.ExecContext(ctx, `DELETE FROM trash WHERE id = ?`, e.Row)
	return target, err
}

// Delete removes a trashed item permanently.
func (t *Trash) Delete(ctx context.Context, e *Entry) error {
	if err := os.RemoveAll(e.TrashPath); err != nil {
		return err
	}
	_, err := t.db.ExecContext(ctx, `DELETE FROM trash WHERE id = ?`, e.Row)
	return err
}

// Locations lists the existing folders holding userID's trashed items (all
// users when 0) whose original path passes keep, plus the app data trash
// folder; deduplicated, in host format.
func (t *Trash) Locations(ctx context.Context, userID int64, keep func(original string) bool) ([]string, error) {
	list, err := t.List(ctx, userID)
	if err != nil {
		return nil, err
	}
	out := []string{}
	seen := map[string]bool{}
	add := func(dir string) {
		dir = filepath.Clean(dir)
		if seen[norm(dir)] {
			return
		}
		if info, err := os.Stat(dir); err != nil || !info.IsDir() {
			return
		}
		seen[norm(dir)] = true
		out = append(out, dir)
	}
	add(filepath.Join(t.dataDir, "trash"))
	for _, e := range list {
		if keep == nil || keep(e.OriginalPath) {
			add(filepath.Dir(e.TrashPath))
		}
	}
	return out, nil
}

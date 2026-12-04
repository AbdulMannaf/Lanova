package app

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"

	"lanova/desktop/internal/activity"
	"lanova/desktop/internal/config"
	"lanova/desktop/internal/db"
	"lanova/desktop/internal/server"
)

// Database administration shared by the CLI (`lanova db ...`) and the GUI.

// NormalizeTarget validates a target database and fills defaults (the SQLite
// path defaults to <dataDir>/lanova.db).
func (a *App) NormalizeTarget(t config.DatabaseConfig) (config.DatabaseConfig, error) {
	t.Driver = strings.ToLower(strings.TrimSpace(t.Driver))
	t.Host = strings.TrimSpace(t.Host)
	t.Database = strings.TrimSpace(t.Database)
	if _, ok := db.Lookup(t.Driver); !ok {
		return t, fmt.Errorf("%w: %q", db.ErrUnsupportedDriver, t.Driver)
	}
	if t.Driver == "sqlite" {
		t.Host, t.Port, t.Database, t.User, t.Password, t.Params, t.DSN = "", 0, "", "", "", "", ""
		if t.Path == "" {
			t.Path = filepath.Join(a.Config.Paths().DataDir, "lanova.db")
		}
		abs, err := filepath.Abs(t.Path)
		if err != nil {
			return t, err
		}
		t.Path = abs
	} else {
		t.Path = ""
	}
	c := config.Default()
	c.Database = t
	return t, c.Validate()
}

// TestDatabase connects to target and closes again (no changes are made).
func (a *App) TestDatabase(ctx context.Context, t config.DatabaseConfig) error {
	t, err := a.NormalizeTarget(t)
	if err != nil {
		return err
	}
	if a.isCurrent(t) {
		return nil
	}
	d, err := db.Connect(ctx, t)
	if err != nil {
		return err
	}
	return d.Close()
}

func (a *App) isCurrent(t config.DatabaseConfig) bool {
	cur := a.DB.Config()
	if cur.Driver != t.Driver {
		return false
	}
	if t.Driver == "sqlite" {
		p1, _ := filepath.Abs(cur.Path)
		return strings.EqualFold(filepath.Clean(p1), filepath.Clean(t.Path))
	}
	info, _ := db.Lookup(t.Driver)
	return info.Location(cur) == info.Location(t)
}

// MigrateResult reports a finished data migration.
type MigrateResult struct {
	Tables   []db.TableCount
	Duration time.Duration
	Target   config.DatabaseConfig
}

// MigrateTo copies every Lanova table from the current database into target
// and then switches lanova.json to it. Steps: test the connection, migrate the
// target schema, require it to be empty (clear=true empties the Lanova tables
// only), copy all tables in foreign-key order in one transaction, reset
// identity sequences, verify per-table row counts, save the configuration.
// The current database is never modified, so switching back is possible.
// The new database is used after Lanova restarts; callers must make sure no
// other process writes to the current database meanwhile (the CLI refuses
// while Lanova runs; the GUI stops its web server first).
func (a *App) MigrateTo(ctx context.Context, t config.DatabaseConfig, clear bool, progress db.Progress) (*MigrateResult, error) {
	start := time.Now()
	t, err := a.NormalizeTarget(t)
	if err != nil {
		return nil, err
	}
	if a.isCurrent(t) {
		return nil, db.ErrSameDatabase
	}
	if t.Driver == "sqlite" {
		if err := os.MkdirAll(filepath.Dir(t.Path), 0o700); err != nil {
			return nil, err
		}
	}
	target, err := db.Connect(ctx, t)
	if err != nil {
		return nil, err
	}
	defer target.Close()
	if err := target.Migrate(ctx); err != nil {
		return nil, err
	}
	counts, err := db.Copy(ctx, a.DB, target, clear, progress)
	if err != nil {
		return nil, err
	}
	if _, err := a.Config.Update(func(c *config.Config) { c.Database = t }); err != nil {
		return nil, fmt.Errorf("data copied but the configuration could not be saved: %w", err)
	}
	var total int64
	for _, c := range counts {
		total += c.Rows
	}
	slog.Info("database migrated", "from", a.DB.Driver, "to", t.Driver, "location", target.Location, "rows", total)
	// Recorded in the new database: the source stays exactly as it was.
	activity.New(target).Record(ctx, activity.DBMigrate, "", "Database moved to "+target.Info().Name,
		map[string]any{"from": a.DB.Driver, "to": t.Driver, "location": target.Location, "rows": total})
	return &MigrateResult{Tables: counts, Duration: time.Since(start), Target: t}, nil
}

// BackupsDir is where backups go by default.
func (a *App) BackupsDir() string { return filepath.Join(a.Config.Paths().DataDir, "backups") }

// BackupDatabase writes a backup to dst. A ".db" file on SQLite uses VACUUM
// INTO (a SQLite file); anything else is the portable logical backup.
func (a *App) BackupDatabase(ctx context.Context, dst string) error {
	var err error
	if a.DB.Driver == "sqlite" && strings.EqualFold(filepath.Ext(dst), ".db") {
		err = a.DB.Backup(ctx, dst)
	} else {
		_, err = a.DB.BackupPortable(ctx, dst)
	}
	if err != nil {
		return err
	}
	a.Activity.Record(ctx, activity.DBBackup, "", "Database backup written", map[string]any{"file": dst})
	return nil
}

// RestoreDatabase replaces every Lanova row with the backup at src (portable
// backup or Lanova SQLite file), in one transaction. A portable backup of the
// current data is written first; its path is returned so the restore can be
// undone. The web server is stopped during the restore and started again.
func (a *App) RestoreDatabase(ctx context.Context, src string, progress db.Progress) (string, []db.TableCount, error) {
	if !db.IsSQLiteFile(src) {
		if _, err := db.ReadBackupHeader(src); err != nil {
			return "", nil, err
		}
	}
	running := a.Server != nil && a.Server.Status().State == server.Running
	if running {
		if err := a.StopServer(); err != nil {
			return "", nil, err
		}
		defer func() {
			if err := a.StartServer(false); err != nil {
				slog.Error("restart web server after restore", "err", err)
			}
		}()
	}
	prev := filepath.Join(a.BackupsDir(), "pre-restore-"+db.DefaultPortableBackupName(time.Now()))
	if _, err := a.DB.BackupPortable(ctx, prev); err != nil {
		return "", nil, fmt.Errorf("back up current data before restoring: %w", err)
	}
	counts, err := a.DB.RestoreFile(ctx, src, progress)
	if err != nil {
		return prev, nil, err
	}
	slog.Info("database restored", "file", src, "previous", prev)
	a.Activity.Record(ctx, activity.DBRestore, "", "Database restored from a backup", map[string]any{"file": src, "previous": prev})
	return prev, counts, nil
}

//go:build !headless

package gui

import (
	"context"
	"os"
	"path/filepath"
	"time"

	"github.com/wailsapp/wails/v2/pkg/runtime"

	"lanova/desktop/internal/config"
	"lanova/desktop/internal/db"
	"lanova/desktop/internal/server"
	"lanova/desktop/internal/uierr"
)

// Database page: driver, location, connection test, backup/restore and the
// guided migration to another database.

// DBTarget is a database connection as edited in the GUI.
type DBTarget struct {
	Driver   string `json:"driver"`
	Host     string `json:"host"`
	Port     int    `json:"port"`
	Database string `json:"database"`
	User     string `json:"user"`
	Password string `json:"password"`
	Params   string `json:"params"`
	Path     string `json:"path"` // SQLite file ("" = default)
}

func (t DBTarget) config() config.DatabaseConfig {
	return config.DatabaseConfig{Driver: t.Driver, Host: t.Host, Port: t.Port, Database: t.Database,
		User: t.User, Password: t.Password, Params: t.Params, Path: t.Path}
}

// DriverInfo describes a supported database.
type DriverInfo struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	DefaultPort int    `json:"defaultPort"`
	NeedsServer bool   `json:"needsServer"`
}

// DatabaseInfo is the current database (the password is never sent).
type DatabaseInfo struct {
	Driver        string       `json:"driver"`
	Location      string       `json:"location"`
	SchemaVersion int64        `json:"schemaVersion"`
	LatestVersion int64        `json:"latestVersion"`
	Drivers       []DriverInfo `json:"drivers"`
	Target        DBTarget     `json:"target"`
}

// MigrationReport is the result of MigrateDatabase.
type MigrationReport struct {
	Tables          []db.TableCount `json:"tables"` // [{name, rows}]
	DurationMs      int64           `json:"durationMs"`
	RestartRequired bool            `json:"restartRequired"`
}

func (b *Bridge) DatabaseInfo() (DatabaseInfo, error) {
	d := b.app.DB
	cur, latest, err := d.MigrationStatus(context.Background())
	if err != nil {
		return DatabaseInfo{}, uierr.ForUI(err)
	}
	c := d.Config()
	info := DatabaseInfo{Driver: d.Driver, Location: d.Location, SchemaVersion: cur, LatestVersion: latest,
		Target: DBTarget{Driver: c.Driver, Host: c.Host, Port: c.Port, Database: c.Database, User: c.User, Params: c.Params, Path: c.Path}}
	for _, drv := range db.Drivers() {
		info.Drivers = append(info.Drivers, DriverInfo{ID: drv.ID, Name: drv.Name, DefaultPort: drv.DefaultPort, NeedsServer: drv.NeedsServer})
	}
	return info, nil
}

// TestDatabase checks that the target can be reached with these credentials.
func (b *Bridge) TestDatabase(t DBTarget) error {
	return uierr.ForUI(b.app.TestDatabase(context.Background(), t.config()))
}

// MigrateDatabase copies all data into the target and switches to it. The web
// server is stopped first and stays stopped: Lanova must restart to use the
// new database. Progress is emitted as "db:migrate" {table, done, total}.
func (b *Bridge) MigrateDatabase(t DBTarget, clearTarget bool) (MigrationReport, error) {
	if b.app.Server.Status().State == server.Running {
		if err := b.app.StopServer(); err != nil {
			return MigrationReport{}, uierr.ForUI(err)
		}
	}
	res, err := b.app.MigrateTo(context.Background(), t.config(), clearTarget, func(table string, done, total int) {
		runtime.EventsEmit(b.ctx, "db:migrate", map[string]any{"table": table, "done": done, "total": total})
	})
	if err != nil {
		return MigrationReport{}, uierr.ForUI(err)
	}
	return MigrationReport{Tables: res.Tables, DurationMs: res.Duration.Milliseconds(), RestartRequired: true}, nil
}

var backupFilters = []runtime.FileFilter{{DisplayName: "Lanova (*.gz, *.db)", Pattern: "*.gz;*.db"}}

// BackupDatabase asks for a file name and writes a portable backup there.
// Returns the path, or "" when the dialog was cancelled.
func (b *Bridge) BackupDatabase() (string, error) {
	_ = os.MkdirAll(b.app.BackupsDir(), 0o700)
	dst, err := runtime.SaveFileDialog(b.ctx, runtime.SaveDialogOptions{
		DefaultDirectory: b.app.BackupsDir(),
		DefaultFilename:  db.DefaultPortableBackupName(time.Now()),
		Filters:          backupFilters,
	})
	if err != nil || dst == "" {
		return "", uierr.ForUI(err)
	}
	dst, _ = filepath.Abs(dst)
	if err := b.app.BackupDatabase(context.Background(), dst); err != nil {
		return "", uierr.ForUI(err)
	}
	return dst, nil
}

// RestoreDatabase asks for a backup file and restores it into the current
// database. Returns the restored file, or "" when cancelled.
func (b *Bridge) RestoreDatabase() (string, error) {
	_ = os.MkdirAll(b.app.BackupsDir(), 0o700)
	src, err := runtime.OpenFileDialog(b.ctx, runtime.OpenDialogOptions{
		DefaultDirectory: b.app.BackupsDir(),
		Filters:          backupFilters,
	})
	if err != nil || src == "" {
		return "", uierr.ForUI(err)
	}
	if _, _, err := b.app.RestoreDatabase(context.Background(), src, func(table string, done, total int) {
		runtime.EventsEmit(b.ctx, "db:migrate", map[string]any{"table": table, "done": done, "total": total})
	}); err != nil {
		return "", uierr.ForUI(err)
	}
	return src, nil
}

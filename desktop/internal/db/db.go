// Package db opens the application database, applies migrations and provides
// backup, restore and data migration. SQLite (pure Go, no CGO) is the default;
// PostgreSQL, MySQL, MariaDB and SQL Server are supported through the Dialect
// layer (see dialect.go and docs/decisions/database-support.md).
package db

import (
	"context"
	"database/sql"
	"embed"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"time"

	"github.com/pressly/goose/v3"
	_ "modernc.org/sqlite"

	"lanova/desktop/internal/config"
)

//go:embed migrations
var migrations embed.FS

// Execer is anything that can execute neutral SQL.
type Execer interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

// Querier is the subset of *DB / *Tx used by application code.
type Querier interface {
	Execer
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
	Dialect() Dialect
}

// DB wraps *sql.DB. Its Exec/Query methods take neutral SQL (see Dialect) and
// rewrite it for the configured engine, so application code is written once.
type DB struct {
	*sql.DB
	Driver   string // driver id, e.g. "sqlite", "postgres"
	Path     string // SQLite file, empty for server databases
	Location string // password-free description of the database
	info     *Driver
	cfg      config.DatabaseConfig
}

// Errors with a stable meaning (mapped to db.* keys for the GUI).
var (
	ErrUnsupportedDriver = errors.New("database driver not supported")
	ErrConnect           = errors.New("could not connect to the database")
	ErrNotEmpty          = errors.New("the target database already contains Lanova data")
	ErrVersionMismatch   = errors.New("the database schema version does not match this version of Lanova")
	ErrBadBackup         = errors.New("the file is not a valid Lanova backup")
	ErrVerify            = errors.New("verification failed: row counts differ")
	ErrSameDatabase      = errors.New("the target is the database currently in use")
)

// Dialect returns the SQL dialect of this database.
func (d *DB) Dialect() Dialect { return d.info.Dialect }

// Info returns the registered driver.
func (d *DB) Info() *Driver { return d.info }

// Config returns the connection settings this database was opened with.
func (d *DB) Config() config.DatabaseConfig { return d.cfg }

func (d *DB) ExecContext(ctx context.Context, q string, args ...any) (sql.Result, error) {
	return d.DB.ExecContext(ctx, d.info.Dialect.Rebind(q), convArgs(args)...)
}

func (d *DB) QueryContext(ctx context.Context, q string, args ...any) (*sql.Rows, error) {
	return d.DB.QueryContext(ctx, d.info.Dialect.Rebind(q), convArgs(args)...)
}

func (d *DB) QueryRowContext(ctx context.Context, q string, args ...any) *sql.Row {
	return d.DB.QueryRowContext(ctx, d.info.Dialect.Rebind(q), convArgs(args)...)
}

// Tx is a transaction with the same neutral-SQL methods.
type Tx struct {
	*sql.Tx
	d Dialect
}

func (d *DB) BeginTx(ctx context.Context, opts *sql.TxOptions) (*Tx, error) {
	tx, err := d.DB.BeginTx(ctx, opts)
	if err != nil {
		return nil, err
	}
	return &Tx{Tx: tx, d: d.info.Dialect}, nil
}

func (t *Tx) Dialect() Dialect { return t.d }

func (t *Tx) ExecContext(ctx context.Context, q string, args ...any) (sql.Result, error) {
	return t.Tx.ExecContext(ctx, t.d.Rebind(q), convArgs(args)...)
}

func (t *Tx) QueryContext(ctx context.Context, q string, args ...any) (*sql.Rows, error) {
	return t.Tx.QueryContext(ctx, t.d.Rebind(q), convArgs(args)...)
}

func (t *Tx) QueryRowContext(ctx context.Context, q string, args ...any) *sql.Row {
	return t.Tx.QueryRowContext(ctx, t.d.Rebind(q), convArgs(args)...)
}

// InTx runs fn in a transaction, committing when it returns nil.
func (d *DB) InTx(ctx context.Context, fn func(tx *Tx) error) error {
	tx, err := d.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback() //nolint:errcheck
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit()
}

// convArgs stores booleans as 0/1 on every engine (some drivers refuse to bind
// a bool to an integer column). The caller's slice is not modified.
func convArgs(args []any) []any {
	var out []any
	for i, a := range args {
		if b, ok := a.(bool); ok {
			if out == nil {
				out = append([]any(nil), args...)
			}
			out[i] = int64(0)
			if b {
				out[i] = int64(1)
			}
		}
	}
	if out == nil {
		return args
	}
	return out
}

// InsertID runs a neutral `INSERT INTO t (...) VALUES (...)` and returns the
// generated id, using RETURNING / OUTPUT where LastInsertId is unsupported.
func InsertID(ctx context.Context, q Querier, query string, args ...any) (int64, error) {
	if rq, ok := q.Dialect().ReturningID(query, "id"); ok {
		var id int64
		err := q.QueryRowContext(ctx, rq, args...).Scan(&id)
		return id, err
	}
	res, err := q.ExecContext(ctx, query, args...)
	if err != nil {
		return 0, err
	}
	return res.LastInsertId()
}

// OpenSQLite opens (creating if needed) the SQLite database and migrates it.
func OpenSQLite(ctx context.Context, path string) (*DB, error) {
	return Open(ctx, config.DatabaseConfig{Driver: "sqlite", Path: path})
}

// Open connects to the configured database (cfg.Path must be resolved for
// SQLite) and applies pending migrations.
func Open(ctx context.Context, cfg config.DatabaseConfig) (*DB, error) {
	d, err := Connect(ctx, cfg)
	if err != nil {
		return nil, err
	}
	if err := d.Migrate(ctx); err != nil {
		d.Close()
		return nil, err
	}
	return d, nil
}

// Connect opens and pings the database without migrating it.
func Connect(ctx context.Context, cfg config.DatabaseConfig) (*DB, error) {
	info, ok := Lookup(cfg.Driver)
	if !ok {
		return nil, errUnsupported(cfg.Driver)
	}
	if info.ID == "sqlite" && cfg.Path != "" {
		if err := os.MkdirAll(filepath.Dir(cfg.Path), 0o700); err != nil {
			return nil, fmt.Errorf("create database directory: %w", err)
		}
	}
	dsn, err := info.DSN(cfg)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrConnect, err)
	}
	sqlDB, err := sql.Open(info.SQLDriver, dsn)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrConnect, err)
	}
	if info.ID == "sqlite" {
		// SQLite allows one writer; a small pool avoids "database is locked"
		// storms while WAL still lets readers run concurrently.
		sqlDB.SetMaxOpenConns(4)
	} else {
		sqlDB.SetMaxOpenConns(16)
		sqlDB.SetConnMaxIdleTime(5 * time.Minute)
	}
	pctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	loc := info.Location(cfg)
	if err := sqlDB.PingContext(pctx); err != nil {
		sqlDB.Close()
		return nil, fmt.Errorf("%w (%s %s): %v", ErrConnect, info.Name, loc, err)
	}
	d := &DB{DB: sqlDB, Driver: info.ID, Location: loc, info: info, cfg: cfg}
	if info.ID == "sqlite" {
		d.Path = cfg.Path
	}
	return d, nil
}

func (d *DB) provider() (*goose.Provider, error) {
	sub, err := fs.Sub(migrations, "migrations/"+d.info.Migrations)
	if err != nil {
		return nil, err
	}
	p, err := goose.NewProvider(d.info.Goose, d.DB, sub)
	if err != nil {
		return nil, fmt.Errorf("load migrations: %w", err)
	}
	return p, nil
}

// LatestVersion is the newest schema version known to this build.
func (d *DB) LatestVersion() (int64, error) {
	p, err := d.provider()
	if err != nil {
		return 0, err
	}
	srcs := p.ListSources()
	if len(srcs) == 0 {
		return 0, nil
	}
	return srcs[len(srcs)-1].Version, nil
}

// Migrate applies all pending migrations. Existing data is preserved; migrations
// are append-only and never edited after release. A database written by a
// newer Lanova is refused (ErrVersionMismatch).
func (d *DB) Migrate(ctx context.Context) error {
	p, err := d.provider()
	if err != nil {
		return err
	}
	if cur, err := p.GetDBVersion(ctx); err == nil {
		if srcs := p.ListSources(); len(srcs) > 0 && cur > srcs[len(srcs)-1].Version {
			return fmt.Errorf("%w: the database is at version %d, this Lanova knows up to %d", ErrVersionMismatch, cur, srcs[len(srcs)-1].Version)
		}
	}
	res, err := p.Up(ctx)
	if err != nil {
		return fmt.Errorf("migrate database: %w", err)
	}
	for _, r := range res {
		slog.Info("database migration applied", "driver", d.Driver, "version", r.Source.Version, "file", filepath.Base(r.Source.Path))
	}
	return nil
}

// MigrationStatus returns the current and latest schema versions.
func (d *DB) MigrationStatus(ctx context.Context) (current, latest int64, err error) {
	p, err := d.provider()
	if err != nil {
		return 0, 0, err
	}
	if current, err = p.GetDBVersion(ctx); err != nil {
		return 0, 0, err
	}
	if srcs := p.ListSources(); len(srcs) > 0 {
		latest = srcs[len(srcs)-1].Version
	}
	return current, latest, nil
}

// Meta reads a value from app_meta ("" when missing).
func (d *DB) Meta(ctx context.Context, key string) (string, error) {
	var v string
	err := d.QueryRowContext(ctx, `SELECT value FROM app_meta WHERE "key" = ?`, key).Scan(&v)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return v, err
}

// SetMeta upserts a value in app_meta.
func (d *DB) SetMeta(ctx context.Context, key, value string) error {
	_, err := d.ExecContext(ctx, d.Dialect().Upsert("app_meta", []string{"key", "value"}, []string{"key"}), key, value)
	return err
}

// Backup writes a consistent, compacted copy of the live SQLite database to dst
// (VACUUM INTO). It is safe while the application is running. Server databases
// use BackupPortable instead.
func (d *DB) Backup(ctx context.Context, dst string) error {
	if d.Driver != "sqlite" {
		return fmt.Errorf("%w: file backups are SQLite-only; use the portable backup", ErrUnsupportedDriver)
	}
	if _, err := os.Stat(dst); err == nil {
		return fmt.Errorf("backup target %s already exists", dst)
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return err
	}
	if _, err := d.DB.ExecContext(ctx, `VACUUM INTO ?`, dst); err != nil {
		return fmt.Errorf("backup database: %w", err)
	}
	return nil
}

// DefaultBackupName returns a timestamped SQLite backup file name.
func DefaultBackupName(now time.Time) string {
	return "lanova-backup-" + now.UTC().Format("20060102-150405") + ".db"
}

// DefaultPortableBackupName returns a timestamped portable backup file name.
func DefaultPortableBackupName(now time.Time) string {
	return "lanova-backup-" + now.UTC().Format("20060102-150405") + PortableExt
}

var sqliteHeader = []byte("SQLite format 3\x00")

// IsSQLiteFile reports whether path starts with the SQLite file header.
func IsSQLiteFile(path string) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	hdr := make([]byte, len(sqliteHeader))
	_, err = io.ReadFull(f, hdr)
	return err == nil && string(hdr) == string(sqliteHeader)
}

// RestoreSQLite replaces the database at dst with the backup at src. The
// application must not have dst open. The current database is first kept as
// dst.pre-restore-<timestamp>, so a restore can itself be undone.
func RestoreSQLite(ctx context.Context, src, dst string) (previous string, err error) {
	if err := verifySQLite(ctx, src); err != nil {
		return "", err
	}
	tmp := dst + ".restore-tmp"
	if err := copyFile(src, tmp); err != nil {
		return "", err
	}
	defer os.Remove(tmp)
	if _, err := os.Stat(dst); err == nil {
		previous = dst + ".pre-restore-" + time.Now().UTC().Format("20060102-150405")
		if err := os.Rename(dst, previous); err != nil {
			return "", fmt.Errorf("keep current database: %w", err)
		}
	}
	for _, sfx := range []string{"-wal", "-shm"} {
		if err := os.Remove(dst + sfx); err != nil && !errors.Is(err, os.ErrNotExist) {
			return previous, err
		}
	}
	if err := os.Rename(tmp, dst); err != nil {
		return previous, fmt.Errorf("install restored database: %w", err)
	}
	return previous, nil
}

func verifySQLite(ctx context.Context, path string) error {
	if !IsSQLiteFile(path) {
		return fmt.Errorf("%w: %s is not a SQLite database", ErrBadBackup, path)
	}
	sqlDB, err := sql.Open("sqlite", "file:"+filepath.ToSlash(path)+"?mode=ro")
	if err != nil {
		return err
	}
	defer sqlDB.Close()
	var res string
	if err := sqlDB.QueryRowContext(ctx, `PRAGMA integrity_check`).Scan(&res); err != nil {
		return fmt.Errorf("check backup: %w", err)
	}
	if res != "ok" {
		return fmt.Errorf("%w: backup is damaged: %s", ErrBadBackup, res)
	}
	var n int
	if err := sqlDB.QueryRowContext(ctx, `SELECT count(*) FROM sqlite_master WHERE name = 'app_meta'`).Scan(&n); err != nil || n == 0 {
		return fmt.Errorf("%w: %s is not a Lanova database", ErrBadBackup, path)
	}
	return nil
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	if err := out.Sync(); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

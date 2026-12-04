package db_test

import (
	"bytes"
	"compress/gzip"
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"lanova/desktop/internal/activity"
	"lanova/desktop/internal/auth"
	"lanova/desktop/internal/config"
	"lanova/desktop/internal/db"
	"lanova/desktop/internal/files"
)

// Integration tests run on SQLite always, and on server databases when the
// matching environment variable holds a connection string (DSN):
//
//	LANOVA_TEST_POSTGRES_DSN   postgres://lanova:lanova@localhost:5432/lanova_test?sslmode=disable
//	LANOVA_TEST_MYSQL_DSN      lanova:lanova@tcp(localhost:3306)/lanova_test
//	LANOVA_TEST_MARIADB_DSN    lanova:lanova@tcp(localhost:3307)/lanova_test
//	LANOVA_TEST_SQLSERVER_DSN  sqlserver://sa:Lanova-Test-1@localhost:1433?database=lanova_test
//
// WARNING: the Lanova tables in those databases are dropped. Use throwaway
// databases. See docs/decisions/database-support.md for docker commands.
func targets(t *testing.T) []config.DatabaseConfig {
	out := []config.DatabaseConfig{{Driver: "sqlite", Path: filepath.Join(t.TempDir(), "it.db")}}
	for drv, env := range map[string]string{
		"postgres":  "LANOVA_TEST_POSTGRES_DSN",
		"mysql":     "LANOVA_TEST_MYSQL_DSN",
		"mariadb":   "LANOVA_TEST_MARIADB_DSN",
		"sqlserver": "LANOVA_TEST_SQLSERVER_DSN",
	} {
		if dsn := os.Getenv(env); dsn != "" {
			out = append(out, config.DatabaseConfig{Driver: drv, DSN: dsn})
		} else {
			t.Logf("%s not set: skipping %s", env, drv)
		}
	}
	return out
}

func openFresh(t *testing.T, cfg config.DatabaseConfig) *db.DB {
	t.Helper()
	if cfg.Driver != "sqlite" {
		db.ResetForTest(t, cfg)
	}
	d, err := db.Open(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	return d
}

func TestIntegration(t *testing.T) {
	for _, cfg := range targets(t) {
		t.Run(cfg.Driver, func(t *testing.T) { runFlow(t, cfg) })
	}
}

func runFlow(t *testing.T, cfg config.DatabaseConfig) {
	ctx := context.Background()
	d := openFresh(t, cfg)

	// Migrations: at the latest version, re-running is a no-op.
	cur, latest, err := d.MigrationStatus(ctx)
	if err != nil || cur != latest || cur < 3 {
		t.Fatalf("migration status %d/%d %v", cur, latest, err)
	}
	if err := d.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	if err := d.SetMeta(ctx, "k", "1"); err != nil {
		t.Fatal(err)
	}
	if err := d.SetMeta(ctx, "k", "2"); err != nil { // upsert
		t.Fatal(err)
	}
	if v, _ := d.Meta(ctx, "k"); v != "2" {
		t.Fatalf("meta %q", v)
	}

	// Auth: seed (idempotent), login, sessions, throttling, users and roles.
	as := auth.NewService(d)
	for i := 0; i < 2; i++ {
		if err := as.Seed(ctx); err != nil {
			t.Fatal(err)
		}
	}
	if !as.UsesDefaultPassword(ctx) {
		t.Fatal("root should use the default password")
	}
	u, sess, token, err := as.Login(ctx, "ROOT", "root", "10.0.0.1", "test") // case-insensitive
	if err != nil || !u.IsRoot || sess.ID == 0 {
		t.Fatalf("login: %v %+v", err, sess)
	}
	if _, u2, err := as.Resolve(ctx, token); err != nil || u2.ID != u.ID {
		t.Fatalf("resolve: %v", err)
	}
	for i := 0; i < 6; i++ {
		_, _, _, _ = as.Login(ctx, "nobody", "x", "10.0.0.2", "")
	}
	if as.LockedFor(ctx, "nobody|10.0.0.2") <= 0 {
		t.Fatal("throttling did not lock")
	}
	roles, err := as.ListRoles(ctx)
	if err != nil || len(roles) == 0 {
		t.Fatalf("roles: %v", err)
	}
	rid, err := as.SaveRole(ctx, 0, auth.RoleInput{Name: "Editors", Permissions: []string{auth.PermBrowse}})
	if err != nil || rid == 0 {
		t.Fatalf("save role: %v", err)
	}
	scopeDir := t.TempDir()
	uid, err := as.SaveUser(ctx, 0, auth.UserInput{Username: "Alice", Password: "pw", Enabled: true, RoleIDs: []int64{rid},
		Scopes: []auth.Scope{{Kind: "path", Path: scopeDir}}})
	if err != nil || uid == 0 {
		t.Fatalf("save user: %v", err)
	}
	if _, err := as.SaveUser(ctx, 0, auth.UserInput{Username: "alice", Password: "pw"}); !errors.Is(err, auth.ErrExists) {
		t.Fatalf("duplicate username (other case) must fail: %v", err)
	}
	if _, err := as.CreateUser(ctx, "ALICE", "", "pw", nil); !errors.Is(err, auth.ErrExists) {
		t.Fatalf("create duplicate: %v", err)
	}
	if err := as.AddScope(ctx, "alice", auth.Scope{Kind: "path", Path: scopeDir}); err != nil { // insert-ignore
		t.Fatal(err)
	}
	alice, err := as.GetUser(ctx, uid)
	if err != nil || len(alice.Scopes) != 1 || !alice.Can(auth.PermBrowse) || !alice.Enabled {
		t.Fatalf("alice: %v %+v", err, alice)
	}
	if err := as.SetPermissionLabel(ctx, auth.PermBrowse, "Look"); err != nil {
		t.Fatal(err)
	}
	if err := as.SetPermissionLabel(ctx, auth.PermBrowse, "Browse files"); err != nil {
		t.Fatal(err)
	}
	if err := as.BlockIP(ctx, "10.9.9.9"); err != nil {
		t.Fatal(err)
	}
	if err := as.BlockIP(ctx, "10.9.9.9"); err != nil { // insert-ignore
		t.Fatal(err)
	}
	if !as.IsBlocked(ctx, "10.9.9.9") {
		t.Fatal("not blocked")
	}
	_, asess, _, err := as.Login(ctx, "alice", "pw", "10.0.0.3", "")
	if err != nil {
		t.Fatal(err)
	}
	if err := as.ChangeOwnPassword(ctx, uid, "pw", "pw2", asess.ID); err != nil {
		t.Fatal(err)
	}
	list, err := as.Sessions(ctx)
	if err != nil || len(list) < 2 {
		t.Fatalf("sessions: %v %d", err, len(list))
	}
	if err := as.Logout(ctx, token); err != nil {
		t.Fatal(err)
	}
	if _, _, err := as.Resolve(ctx, token); err == nil {
		t.Fatal("revoked session still valid")
	}

	// Activity.
	rec := activity.New(d)
	rec.Record(ctx, activity.AppStart, "", "started", map[string]any{"password": "x", "v": 1})
	rec.RecordEvent(ctx, activity.Event{Type: activity.FileUpload, UserID: uid, Actor: "Alice", Path: filepath.Join(scopeDir, "a.txt")})
	if es, err := rec.List(ctx, 10); err != nil || len(es) != 2 || es[1].Details["password"] != nil {
		t.Fatalf("activity: %v %+v", err, es)
	}
	if fe, err := rec.ListFileEvents(ctx, uid, 5); err != nil || len(fe) != 1 {
		t.Fatalf("file events: %v %d", err, len(fe))
	}

	// Trash.
	tr := files.NewTrash(d, filepath.Join(t.TempDir(), "appdata"))
	f := filepath.Join(scopeDir, "doc.txt")
	_ = os.WriteFile(f, []byte("hi"), 0o600)
	id, err := tr.MoveID(ctx, uid, f)
	if err != nil {
		t.Fatal(err)
	}
	e, err := tr.Get(ctx, id, uid)
	if err != nil || e.Name != "doc.txt" || e.IsDir {
		t.Fatalf("trash get: %v %+v", err, e)
	}
	if got, err := tr.Restore(ctx, e); err != nil || got != f {
		t.Fatalf("restore: %v %s", err, got)
	}

	// Stars (insert-ignore with composite key).
	ins := d.Dialect().InsertIgnore("stars", []string{"user_id", "path"}, []string{"user_id", "path"})
	for i := 0; i < 2; i++ {
		if _, err := d.ExecContext(ctx, ins, uid, f); err != nil {
			t.Fatal(err)
		}
	}

	// Identity continues after explicit-id copies (checked below).
	before, err := db.CountRows(ctx, d)
	if err != nil {
		t.Fatal(err)
	}

	// Portable backup and verified restore into a fresh SQLite database.
	bk := filepath.Join(t.TempDir(), "b"+db.PortableExt)
	if _, err := d.BackupPortable(ctx, bk); err != nil {
		t.Fatal(err)
	}
	if h, err := db.ReadBackupHeader(bk); err != nil || h.SchemaVersion != cur || h.Driver != cfg.Driver {
		t.Fatalf("header: %v %+v", err, h)
	}
	other := openFresh(t, config.DatabaseConfig{Driver: "sqlite", Path: filepath.Join(t.TempDir(), "o.db")})
	if _, err := other.RestoreFile(ctx, bk, nil); err != nil {
		t.Fatal(err)
	}
	assertCounts(t, other, before)

	// Restore back into the original (replaces its rows in one transaction).
	_ = d.SetMeta(ctx, "k", "after-backup")
	if _, err := d.RestoreFile(ctx, bk, nil); err != nil {
		t.Fatal(err)
	}
	if v, _ := d.Meta(ctx, "k"); v != "2" {
		t.Fatalf("restored meta %q", v)
	}
	assertCounts(t, d, before)

	// Data migration: into an empty SQLite database and back with clear.
	back := openFresh(t, config.DatabaseConfig{Driver: "sqlite", Path: filepath.Join(t.TempDir(), "m.db")})
	counts, err := db.Copy(ctx, d, back, false, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(counts) != len(db.Tables) {
		t.Fatalf("counts %v", counts)
	}
	if _, err := db.Copy(ctx, d, back, false, nil); !errors.Is(err, db.ErrNotEmpty) {
		t.Fatalf("copy into non-empty: %v", err)
	}
	var progressed int
	if _, err := db.Copy(ctx, back, d, true, func(string, int, int) { progressed++ }); err != nil {
		t.Fatal(err)
	}
	if progressed == 0 {
		t.Fatal("no progress reported")
	}
	assertCounts(t, d, before)

	// Users still sign in and new rows get fresh ids after the copies.
	if _, s2, _, err := as.Login(ctx, "alice", "pw2", "10.0.0.4", ""); err != nil || s2.ID <= asess.ID {
		t.Fatalf("login after copy: %v %+v", err, s2)
	}
	if id2, err := as.SaveRole(ctx, 0, auth.RoleInput{Name: "Later"}); err != nil || id2 <= rid {
		t.Fatalf("role id after copy %d: %v", id2, err)
	}
}

func assertCounts(t *testing.T, d *db.DB, want []db.TableCount) {
	t.Helper()
	got, err := db.CountRows(context.Background(), d)
	if err != nil {
		t.Fatal(err)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("%s: %d rows, want %d", want[i].Name, got[i].Rows, want[i].Rows)
		}
	}
}

func TestRestoreRejectsNewerSchema(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	d := openFresh(t, config.DatabaseConfig{Driver: "sqlite", Path: filepath.Join(dir, "a.db")})
	bk := filepath.Join(dir, "b"+db.PortableExt)
	if _, err := d.BackupPortable(ctx, bk); err != nil {
		t.Fatal(err)
	}
	if _, err := d.BackupPortable(ctx, bk); err == nil {
		t.Fatal("backup must not overwrite")
	}
	// A truncated file is rejected and leaves the data untouched.
	raw, _ := os.ReadFile(bk)
	bad := filepath.Join(dir, "bad"+db.PortableExt)
	_ = os.WriteFile(bad, raw[:len(raw)/2], 0o600)
	_ = d.SetMeta(ctx, "x", "keep")
	if _, err := d.RestoreFile(ctx, bad, nil); err == nil {
		t.Fatal("truncated backup accepted")
	}
	if v, _ := d.Meta(ctx, "x"); v != "keep" {
		t.Fatal("failed restore changed data")
	}
	// A backup from a newer Lanova (schema version) is refused.
	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	_, _ = zw.Write([]byte(`{"format":"lanova-backup","formatVersion":1,"schemaVersion":999,"driver":"sqlite","created":"x"}` + "\n"))
	_ = zw.Close()
	_ = os.WriteFile(bad, buf.Bytes(), 0o600)
	if _, err := d.RestoreFile(ctx, bad, nil); !errors.Is(err, db.ErrVersionMismatch) {
		t.Fatalf("newer schema: %v", err)
	}
	_ = os.WriteFile(bad, []byte("not a backup"), 0o600)
	if _, err := d.RestoreFile(ctx, bad, nil); !errors.Is(err, db.ErrBadBackup) {
		t.Fatalf("garbage: %v", err)
	}
}

func TestRestoreFromSQLiteFileIntoAnyDriver(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	src := openFresh(t, config.DatabaseConfig{Driver: "sqlite", Path: filepath.Join(dir, "src.db")})
	_ = auth.NewService(src).Seed(ctx)
	file := filepath.Join(dir, "vac.db")
	if err := src.Backup(ctx, file); err != nil {
		t.Fatal(err)
	}
	want, _ := db.CountRows(ctx, src)
	for _, cfg := range targets(t) {
		t.Run(cfg.Driver, func(t *testing.T) {
			d := openFresh(t, cfg)
			if _, err := d.RestoreFile(ctx, file, nil); err != nil {
				t.Fatal(err)
			}
			assertCounts(t, d, want)
		})
	}
}

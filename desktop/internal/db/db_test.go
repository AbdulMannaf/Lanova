package db

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestMigrateBackupRestore(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	path := filepath.Join(dir, "lanova.db")
	d, err := OpenSQLite(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	if err := d.SetMeta(ctx, "k", "before"); err != nil {
		t.Fatal(err)
	}
	cur, latest, err := d.MigrationStatus(ctx)
	if err != nil || cur != latest || cur == 0 {
		t.Fatalf("migration status %d/%d %v", cur, latest, err)
	}
	backup := filepath.Join(dir, "b.db")
	if err := d.Backup(ctx, backup); err != nil {
		t.Fatal(err)
	}
	if err := d.Backup(ctx, backup); err == nil {
		t.Fatal("backup must not overwrite an existing file")
	}
	_ = d.SetMeta(ctx, "k", "after")
	d.Close()

	prev, err := RestoreSQLite(ctx, backup, path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(prev); err != nil {
		t.Fatal("previous database not kept:", err)
	}
	d, err = OpenSQLite(ctx, path) // reopening is idempotent: no duplicate migrations
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	if v, _ := d.Meta(ctx, "k"); v != "before" {
		t.Fatalf("restored value %q", v)
	}
}

func TestRestoreRejectsNonDatabase(t *testing.T) {
	dir := t.TempDir()
	bad := filepath.Join(dir, "bad.db")
	_ = os.WriteFile(bad, []byte("hello"), 0o600)
	if _, err := RestoreSQLite(context.Background(), bad, filepath.Join(dir, "x.db")); err == nil {
		t.Fatal("expected error")
	}
}

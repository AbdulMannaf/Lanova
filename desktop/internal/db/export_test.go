package db

import (
	"context"
	"testing"

	"lanova/desktop/internal/config"
)

// ResetForTest drops every Lanova table and the goose version table, so an
// integration test starts from an empty server database. Test-only.
func ResetForTest(t *testing.T, cfg config.DatabaseConfig) {
	t.Helper()
	d, err := Connect(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	for i := len(Tables) - 1; i >= 0; i-- {
		_, _ = d.DB.Exec("DROP TABLE IF EXISTS " + d.Dialect().Quote(Tables[i].Name))
	}
	_, _ = d.DB.Exec("DROP TABLE IF EXISTS " + d.Dialect().Quote("goose_db_version"))
}

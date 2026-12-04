package db

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"path/filepath"
	"strings"

	"github.com/pressly/goose/v3"
	"modernc.org/sqlite"

	"lanova/desktop/internal/config"
)

type sqliteDialect struct{}

func (sqliteDialect) Name() string { return "sqlite" }

func (d sqliteDialect) Rebind(q string) string {
	return rebind(q, func(int) string { return "?" }, d.Quote)
}

func (sqliteDialect) Quote(s string) string { return `"` + strings.ReplaceAll(s, `"`, `""`) + `"` }

func (d sqliteDialect) InsertIgnore(table string, cols, keys []string) string {
	return fmt.Sprintf("INSERT INTO %s (%s) VALUES (%s) ON CONFLICT (%s) DO NOTHING",
		d.Quote(table), quoteAll(d, cols), placeholders(len(cols)), quoteAll(d, keys))
}

func (d sqliteDialect) Upsert(table string, cols, keys []string) string {
	return upsertExcluded(d, table, cols, keys)
}

// upsertExcluded is the SQLite/PostgreSQL ON CONFLICT ... DO UPDATE form.
func upsertExcluded(d Dialect, table string, cols, keys []string) string {
	var set []string
	for _, c := range nonKeys(cols, keys) {
		set = append(set, d.Quote(c)+" = excluded."+d.Quote(c))
	}
	action := "DO NOTHING"
	if len(set) > 0 {
		action = "DO UPDATE SET " + strings.Join(set, ", ")
	}
	return fmt.Sprintf("INSERT INTO %s (%s) VALUES (%s) ON CONFLICT (%s) %s",
		d.Quote(table), quoteAll(d, cols), placeholders(len(cols)), quoteAll(d, keys), action)
}

func (sqliteDialect) LikePrefix(s string) string { return likeEscapeWith(s, "%_") }

func (sqliteDialect) ReturningID(q, _ string) (string, bool) { return q, false }

func (sqliteDialect) IdentityInsert(string, bool) string { return "" }

// ResetIdentity: AUTOINCREMENT records the largest explicit id in sqlite_sequence itself.
func (sqliteDialect) ResetIdentity(context.Context, Execer, string, string) error { return nil }

func (sqliteDialect) IsUniqueViolation(err error) bool {
	var se *sqlite.Error
	if errors.As(err, &se) {
		c := se.Code()
		return c == 2067 || c == 1555 // SQLITE_CONSTRAINT_UNIQUE, SQLITE_CONSTRAINT_PRIMARYKEY
	}
	return false
}

func sqliteDSN(path string) string {
	q := url.Values{}
	q.Add("_pragma", "foreign_keys(1)")
	q.Add("_pragma", "journal_mode(WAL)")
	q.Add("_pragma", "busy_timeout(10000)")
	q.Add("_pragma", "synchronous(NORMAL)")
	return "file:" + filepath.ToSlash(path) + "?" + q.Encode()
}

func init() {
	Register(&Driver{
		ID: "sqlite", Name: "SQLite", SQLDriver: "sqlite", Goose: goose.DialectSQLite3,
		Migrations: "sqlite", Dialect: sqliteDialect{},
		DSN: func(c config.DatabaseConfig) (string, error) {
			if c.Path == "" {
				return "", errors.New("SQLite database path is empty")
			}
			return sqliteDSN(c.Path), nil
		},
		Location: func(c config.DatabaseConfig) string { return c.Path },
	})
}

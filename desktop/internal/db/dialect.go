package db

import (
	"context"
	"fmt"
	"sort"
	"strings"

	"github.com/pressly/goose/v3"

	"lanova/desktop/internal/config"
)

// Dialect hides the SQL differences between database engines. Application SQL
// is written once in a neutral form and rewritten by Rebind:
//
//   - `?` placeholders (rewritten to $1 / @p1 where needed);
//   - "double-quoted" identifiers for reserved words such as "key";
//   - a trailing `LIMIT n` / `LIMIT ?` (rewritten for SQL Server);
//   - booleans are stored as integers 0/1 (bool arguments are converted);
//   - timestamps are RFC 3339 strings in text columns, so every engine stores
//     the same bytes and data migration is a straight copy.
//
// Anything else engine-specific (insert-ignore, upsert, LIKE escaping,
// generated ids, identity reset, error classification) goes through the
// methods below. Adding a database means implementing this interface,
// registering a Driver and adding migrations/<id>/.
type Dialect interface {
	// Name is the dialect id (sqlite, postgres, mysql, sqlserver).
	Name() string
	// Rebind rewrites a neutral query into this dialect.
	Rebind(query string) string
	// Quote quotes an identifier.
	Quote(ident string) string
	// InsertIgnore returns an insert of cols (one `?` per column) that does
	// nothing when a row with the same key columns exists.
	InsertIgnore(table string, cols, keys []string) string
	// Upsert returns an insert of cols that updates the non-key columns when a
	// row with the same keys exists.
	Upsert(table string, cols, keys []string) string
	// LikePrefix returns a LIKE pattern matching strings starting with s; use
	// it with `LIKE ? ESCAPE '!'`.
	LikePrefix(s string) string
	// ReturningID adapts `INSERT INTO t (...) VALUES (...)` so that it returns
	// the generated id as a row. ok=false means use sql.Result.LastInsertId.
	ReturningID(query, idCol string) (q string, ok bool)
	// IdentityInsert returns the statements needed around inserting explicit
	// ids into an identity column (empty when not needed).
	IdentityInsert(table string, on bool) string
	// ResetIdentity moves the id generator past the largest stored id.
	ResetIdentity(ctx context.Context, ex Execer, table, idCol string) error
	// IsUniqueViolation reports a unique/primary key violation.
	IsUniqueViolation(err error) bool
}

// Driver describes one supported database. Every driver registers itself in
// an init function of its dialect_<id>.go file.
type Driver struct {
	ID          string // config value: sqlite | postgres | mysql | mariadb | sqlserver
	Name        string // display name
	DefaultPort int
	NeedsServer bool
	SQLDriver   string        // database/sql driver name
	Goose       goose.Dialect // goose dialect for migrations
	Migrations  string        // directory under migrations/
	Dialect     Dialect
	// DSN builds the connection string from the structured fields (cfg.DSN,
	// when set, is used as-is).
	DSN func(cfg config.DatabaseConfig) (string, error)
	// Location is a password-free description of the target.
	Location func(cfg config.DatabaseConfig) string
}

var drivers = map[string]*Driver{}

// Register adds a driver; called from init functions.
func Register(d *Driver) { drivers[d.ID] = d }

// Lookup returns a registered driver.
func Lookup(id string) (*Driver, bool) {
	d, ok := drivers[id]
	return d, ok
}

// Drivers lists the supported databases, SQLite first.
func Drivers() []*Driver {
	out := make([]*Driver, 0, len(drivers))
	for _, d := range drivers {
		out = append(out, d)
	}
	order := map[string]int{"sqlite": 0, "postgres": 1, "mysql": 2, "mariadb": 3, "sqlserver": 4}
	sort.Slice(out, func(i, j int) bool {
		oi, oki := order[out[i].ID]
		oj, okj := order[out[j].ID]
		if !oki {
			oi = 100
		}
		if !okj {
			oj = 100
		}
		if oi != oj {
			return oi < oj
		}
		return out[i].ID < out[j].ID
	})
	return out
}

// rebind is the shared neutral-SQL rewriter: ph renders placeholder n (1-based),
// quote renders a "double-quoted" identifier. Single-quoted literals are copied
// verbatim (so '?' and '"' inside them are untouched).
func rebind(q string, ph func(n int) string, quote func(string) string) string {
	var b strings.Builder
	b.Grow(len(q) + 16)
	n := 0
	for i := 0; i < len(q); i++ {
		c := q[i]
		switch c {
		case '\'':
			j := i + 1
			for j < len(q) {
				if q[j] == '\'' {
					if j+1 < len(q) && q[j+1] == '\'' { // escaped ''
						j += 2
						continue
					}
					break
				}
				j++
			}
			if j >= len(q) {
				j = len(q) - 1
			}
			b.WriteString(q[i : j+1])
			i = j
		case '"':
			j := strings.IndexByte(q[i+1:], '"')
			if j < 0 {
				b.WriteString(q[i:])
				return b.String()
			}
			b.WriteString(quote(q[i+1 : i+1+j]))
			i += j + 1
		case '?':
			n++
			b.WriteString(ph(n))
		default:
			b.WriteByte(c)
		}
	}
	return b.String()
}

func placeholders(n int) string {
	return strings.TrimSuffix(strings.Repeat("?, ", n), ", ")
}

func quoteAll(d Dialect, cols []string) string {
	q := make([]string, len(cols))
	for i, c := range cols {
		q[i] = d.Quote(c)
	}
	return strings.Join(q, ", ")
}

func nonKeys(cols, keys []string) []string {
	var out []string
	for _, c := range cols {
		isKey := false
		for _, k := range keys {
			if k == c {
				isKey = true
			}
		}
		if !isKey {
			out = append(out, c)
		}
	}
	return out
}

// likeEscapeWith escapes LIKE wildcards with '!' and appends '%'.
func likeEscapeWith(s, specials string) string {
	var b strings.Builder
	for _, r := range s {
		if r == '!' || strings.ContainsRune(specials, r) {
			b.WriteByte('!')
		}
		b.WriteRune(r)
	}
	b.WriteByte('%')
	return b.String()
}

// injectBefore inserts clause before the first " VALUES" of an INSERT.
func injectBefore(q, word, clause string) (string, bool) {
	i := strings.Index(strings.ToUpper(q), word)
	if i < 0 {
		return q, false
	}
	return q[:i] + clause + q[i:], true
}

func errUnsupported(id string) error {
	return fmt.Errorf("%w: %q", ErrUnsupportedDriver, id)
}

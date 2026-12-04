package db

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/url"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5/pgconn"
	_ "github.com/jackc/pgx/v5/stdlib" // registers "pgx"
	"github.com/pressly/goose/v3"

	"lanova/desktop/internal/config"
)

type postgresDialect struct{}

func (postgresDialect) Name() string { return "postgres" }

func (d postgresDialect) Rebind(q string) string {
	return rebind(q, func(n int) string { return "$" + strconv.Itoa(n) }, d.Quote)
}

func (postgresDialect) Quote(s string) string { return `"` + strings.ReplaceAll(s, `"`, `""`) + `"` }

func (d postgresDialect) InsertIgnore(table string, cols, keys []string) string {
	return fmt.Sprintf("INSERT INTO %s (%s) VALUES (%s) ON CONFLICT (%s) DO NOTHING",
		d.Quote(table), quoteAll(d, cols), placeholders(len(cols)), quoteAll(d, keys))
}

func (d postgresDialect) Upsert(table string, cols, keys []string) string {
	return upsertExcluded(d, table, cols, keys)
}

func (postgresDialect) LikePrefix(s string) string { return likeEscapeWith(s, "%_") }

func (d postgresDialect) ReturningID(q, idCol string) (string, bool) {
	return q + " RETURNING " + d.Quote(idCol), true
}

func (postgresDialect) IdentityInsert(string, bool) string { return "" }

// ResetIdentity sets the identity sequence so the next id is MAX(id)+1.
func (d postgresDialect) ResetIdentity(ctx context.Context, ex Execer, table, idCol string) error {
	q := fmt.Sprintf(`SELECT setval(pg_get_serial_sequence('%s', '%s'), COALESCE((SELECT MAX(%s) FROM %s), 0) + 1, false)`,
		table, idCol, d.Quote(idCol), d.Quote(table))
	_, err := ex.ExecContext(ctx, q)
	return err
}

func (postgresDialect) IsUniqueViolation(err error) bool {
	var pe *pgconn.PgError
	return errors.As(err, &pe) && pe.Code == "23505"
}

func hostPort(c config.DatabaseConfig, def int) string {
	port := c.Port
	if port == 0 {
		port = def
	}
	return net.JoinHostPort(c.Host, strconv.Itoa(port))
}

// redactURL removes the password and query from a URL-style DSN.
func redactURL(dsn string) string {
	u, err := url.Parse(dsn)
	if err != nil || u.Host == "" {
		return "(custom connection string)"
	}
	return u.Scheme + "://" + u.Host + u.Path
}

func init() {
	Register(&Driver{
		ID: "postgres", Name: "PostgreSQL", DefaultPort: 5432, NeedsServer: true,
		SQLDriver: "pgx", Goose: goose.DialectPostgres, Migrations: "postgres", Dialect: postgresDialect{},
		DSN: func(c config.DatabaseConfig) (string, error) {
			if c.DSN != "" {
				return c.DSN, nil
			}
			u := url.URL{Scheme: "postgres", Host: hostPort(c, 5432), Path: "/" + c.Database}
			if c.User != "" {
				u.User = url.UserPassword(c.User, c.Password)
			}
			u.RawQuery = c.Params
			return u.String(), nil
		},
		Location: func(c config.DatabaseConfig) string {
			if c.DSN != "" {
				return redactURL(c.DSN)
			}
			return fmt.Sprintf("postgres://%s/%s", hostPort(c, 5432), c.Database)
		},
	})
}

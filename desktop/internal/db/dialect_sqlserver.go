package db

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	mssql "github.com/microsoft/go-mssqldb"
	"github.com/pressly/goose/v3"

	"lanova/desktop/internal/config"
)

type sqlserverDialect struct{}

func (sqlserverDialect) Name() string { return "sqlserver" }

// trailingLimit matches a final "LIMIT n" / "LIMIT ?" (such queries always ORDER BY).
var trailingLimit = regexp.MustCompile(`(?i)\s+LIMIT\s+(\?|\d+)\s*$`)

func (d sqlserverDialect) Rebind(q string) string {
	q = trailingLimit.ReplaceAllString(q, " OFFSET 0 ROWS FETCH NEXT $1 ROWS ONLY")
	return rebind(q, func(n int) string { return "@p" + strconv.Itoa(n) }, d.Quote)
}

func (sqlserverDialect) Quote(s string) string { return "[" + strings.ReplaceAll(s, "]", "]]") + "]" }

// merge builds a MERGE statement; each column value is bound exactly once.
func (d sqlserverDialect) merge(table string, cols, keys []string, update bool) string {
	src := make([]string, len(cols))
	ins := make([]string, len(cols))
	for i, c := range cols {
		src[i] = "? AS " + d.Quote(c)
		ins[i] = "src." + d.Quote(c)
	}
	on := make([]string, len(keys))
	for i, k := range keys {
		on[i] = "tgt." + d.Quote(k) + " = src." + d.Quote(k)
	}
	q := fmt.Sprintf("MERGE INTO %s WITH (HOLDLOCK) AS tgt USING (SELECT %s) AS src ON %s",
		d.Quote(table), strings.Join(src, ", "), strings.Join(on, " AND "))
	if update {
		var set []string
		for _, c := range nonKeys(cols, keys) {
			set = append(set, "tgt."+d.Quote(c)+" = src."+d.Quote(c))
		}
		if len(set) > 0 {
			q += " WHEN MATCHED THEN UPDATE SET " + strings.Join(set, ", ")
		}
	}
	return q + fmt.Sprintf(" WHEN NOT MATCHED THEN INSERT (%s) VALUES (%s);", quoteAll(d, cols), strings.Join(ins, ", "))
}

func (d sqlserverDialect) InsertIgnore(table string, cols, keys []string) string {
	return d.merge(table, cols, keys, false)
}

func (d sqlserverDialect) Upsert(table string, cols, keys []string) string {
	return d.merge(table, cols, keys, true)
}

// LikePrefix also escapes '[' which opens a character class in T-SQL LIKE.
func (sqlserverDialect) LikePrefix(s string) string { return likeEscapeWith(s, "%_[") }

func (d sqlserverDialect) ReturningID(q, idCol string) (string, bool) {
	return injectBefore(q, " VALUES", " OUTPUT INSERTED."+d.Quote(idCol))
}

func (d sqlserverDialect) IdentityInsert(table string, on bool) string {
	s := "OFF"
	if on {
		s = "ON"
	}
	return "SET IDENTITY_INSERT " + d.Quote(table) + " " + s
}

// ResetIdentity: inserting explicit ids with IDENTITY_INSERT already advances
// the identity seed past the largest id.
func (sqlserverDialect) ResetIdentity(context.Context, Execer, string, string) error { return nil }

func (sqlserverDialect) IsUniqueViolation(err error) bool {
	var me mssql.Error
	if errors.As(err, &me) {
		return me.Number == 2627 || me.Number == 2601
	}
	var mp *mssql.Error
	return errors.As(err, &mp) && (mp.Number == 2627 || mp.Number == 2601)
}

func init() {
	Register(&Driver{
		ID: "sqlserver", Name: "Microsoft SQL Server", DefaultPort: 1433, NeedsServer: true,
		SQLDriver: "sqlserver", Goose: goose.DialectMSSQL, Migrations: "sqlserver", Dialect: sqlserverDialect{},
		DSN: func(c config.DatabaseConfig) (string, error) {
			if c.DSN != "" {
				return c.DSN, nil
			}
			q, err := url.ParseQuery(c.Params)
			if err != nil {
				return "", fmt.Errorf("database parameters: %w", err)
			}
			q.Set("database", c.Database)
			u := url.URL{Scheme: "sqlserver", Host: hostPort(c, 1433), RawQuery: q.Encode()}
			if c.User != "" {
				u.User = url.UserPassword(c.User, c.Password)
			}
			return u.String(), nil
		},
		Location: func(c config.DatabaseConfig) string {
			if c.DSN != "" {
				if u, err := url.Parse(c.DSN); err == nil && u.Host != "" {
					return "sqlserver://" + u.Host + "/" + u.Query().Get("database")
				}
				return "(custom connection string)"
			}
			return fmt.Sprintf("sqlserver://%s/%s", hostPort(c, 1433), c.Database)
		},
	})
}

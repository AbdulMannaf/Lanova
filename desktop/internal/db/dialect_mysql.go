package db

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"strings"

	"github.com/go-sql-driver/mysql"
	"github.com/pressly/goose/v3"

	"lanova/desktop/internal/config"
)

// mysqlDialect serves MySQL and MariaDB. Both use the same SQL and migration
// set; only the id and display name differ.
type mysqlDialect struct{ id string }

func (d mysqlDialect) Name() string { return d.id }

func (d mysqlDialect) Rebind(q string) string {
	return rebind(q, func(int) string { return "?" }, d.Quote)
}

func (mysqlDialect) Quote(s string) string { return "`" + strings.ReplaceAll(s, "`", "``") + "`" }

// InsertIgnore uses a no-op ON DUPLICATE KEY UPDATE rather than INSERT IGNORE,
// which would also hide unrelated errors (bad values, foreign keys).
func (d mysqlDialect) InsertIgnore(table string, cols, keys []string) string {
	k := d.Quote(keys[0])
	return fmt.Sprintf("INSERT INTO %s (%s) VALUES (%s) ON DUPLICATE KEY UPDATE %s = %s",
		d.Quote(table), quoteAll(d, cols), placeholders(len(cols)), k, k)
}

func (d mysqlDialect) Upsert(table string, cols, keys []string) string {
	var set []string
	for _, c := range nonKeys(cols, keys) {
		set = append(set, d.Quote(c)+" = VALUES("+d.Quote(c)+")")
	}
	if len(set) == 0 {
		return d.InsertIgnore(table, cols, keys)
	}
	return fmt.Sprintf("INSERT INTO %s (%s) VALUES (%s) ON DUPLICATE KEY UPDATE %s",
		d.Quote(table), quoteAll(d, cols), placeholders(len(cols)), strings.Join(set, ", "))
}

func (mysqlDialect) LikePrefix(s string) string { return likeEscapeWith(s, "%_") }

func (mysqlDialect) ReturningID(q, _ string) (string, bool) { return q, false }

func (mysqlDialect) IdentityInsert(string, bool) string { return "" }

// ResetIdentity: InnoDB moves AUTO_INCREMENT past explicitly inserted ids.
func (mysqlDialect) ResetIdentity(context.Context, Execer, string, string) error { return nil }

func (mysqlDialect) IsUniqueViolation(err error) bool {
	var me *mysql.MySQLError
	return errors.As(err, &me) && me.Number == 1062
}

func mysqlDSN(c config.DatabaseConfig) (string, error) {
	if c.DSN != "" {
		return c.DSN, nil
	}
	mc := mysql.NewConfig()
	mc.User = c.User
	mc.Passwd = c.Password
	mc.Net = "tcp"
	mc.Addr = hostPort(c, 3306)
	mc.DBName = c.Database
	mc.Collation = "utf8mb4_unicode_ci"
	if c.Params != "" {
		vals, err := url.ParseQuery(c.Params)
		if err != nil {
			return "", fmt.Errorf("database parameters: %w", err)
		}
		mc.Params = map[string]string{}
		for k := range vals {
			mc.Params[k] = vals.Get(k)
		}
	}
	return mc.FormatDSN(), nil
}

func mysqlLocation(c config.DatabaseConfig) string {
	if c.DSN != "" {
		if mc, err := mysql.ParseDSN(c.DSN); err == nil {
			return fmt.Sprintf("%s/%s", mc.Addr, mc.DBName)
		}
		return "(custom connection string)"
	}
	return fmt.Sprintf("%s/%s", hostPort(c, 3306), c.Database)
}

func init() {
	for _, d := range []struct{ id, name string }{{"mysql", "MySQL"}, {"mariadb", "MariaDB"}} {
		Register(&Driver{
			ID: d.id, Name: d.name, DefaultPort: 3306, NeedsServer: true,
			SQLDriver: "mysql", Goose: goose.DialectMySQL, Migrations: "mysql", Dialect: mysqlDialect{id: d.id},
			DSN: mysqlDSN, Location: mysqlLocation,
		})
	}
}

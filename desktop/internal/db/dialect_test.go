package db

import (
	"strings"
	"testing"
)

func dialects() map[string]Dialect {
	return map[string]Dialect{
		"sqlite":    sqliteDialect{},
		"postgres":  postgresDialect{},
		"mysql":     mysqlDialect{id: "mysql"},
		"mariadb":   mysqlDialect{id: "mariadb"},
		"sqlserver": sqlserverDialect{},
	}
}

func TestRebind(t *testing.T) {
	q := `SELECT "key", value FROM app_meta WHERE "key" = ? AND value <> '?"x"' AND type LIKE 'it''s ?' ORDER BY id DESC LIMIT ?`
	want := map[string]string{
		"sqlite":    `SELECT "key", value FROM app_meta WHERE "key" = ? AND value <> '?"x"' AND type LIKE 'it''s ?' ORDER BY id DESC LIMIT ?`,
		"postgres":  `SELECT "key", value FROM app_meta WHERE "key" = $1 AND value <> '?"x"' AND type LIKE 'it''s ?' ORDER BY id DESC LIMIT $2`,
		"mysql":     "SELECT `key`, value FROM app_meta WHERE `key` = ? AND value <> '?\"x\"' AND type LIKE 'it''s ?' ORDER BY id DESC LIMIT ?",
		"mariadb":   "SELECT `key`, value FROM app_meta WHERE `key` = ? AND value <> '?\"x\"' AND type LIKE 'it''s ?' ORDER BY id DESC LIMIT ?",
		"sqlserver": `SELECT [key], value FROM app_meta WHERE [key] = @p1 AND value <> '?"x"' AND type LIKE 'it''s ?' ORDER BY id DESC OFFSET 0 ROWS FETCH NEXT @p2 ROWS ONLY`,
	}
	for name, d := range dialects() {
		if got := d.Rebind(q); got != want[name] {
			t.Errorf("%s:\n got %s\nwant %s", name, got, want[name])
		}
	}
	if got := (sqlserverDialect{}).Rebind(`SELECT a FROM t ORDER BY a LIMIT 200`); !strings.HasSuffix(got, "OFFSET 0 ROWS FETCH NEXT 200 ROWS ONLY") {
		t.Errorf("sqlserver literal limit: %s", got)
	}
}

func TestInsertIgnoreAndUpsert(t *testing.T) {
	cols, keys := []string{"key", "value"}, []string{"key"}
	ignore := map[string]string{
		"sqlite":    `INSERT INTO "app_meta" ("key", "value") VALUES (?, ?) ON CONFLICT ("key") DO NOTHING`,
		"postgres":  `INSERT INTO "app_meta" ("key", "value") VALUES (?, ?) ON CONFLICT ("key") DO NOTHING`,
		"mysql":     "INSERT INTO `app_meta` (`key`, `value`) VALUES (?, ?) ON DUPLICATE KEY UPDATE `key` = `key`",
		"sqlserver": `MERGE INTO [app_meta] WITH (HOLDLOCK) AS tgt USING (SELECT ? AS [key], ? AS [value]) AS src ON tgt.[key] = src.[key] WHEN NOT MATCHED THEN INSERT ([key], [value]) VALUES (src.[key], src.[value]);`,
	}
	upsert := map[string]string{
		"sqlite":    `INSERT INTO "app_meta" ("key", "value") VALUES (?, ?) ON CONFLICT ("key") DO UPDATE SET "value" = excluded."value"`,
		"postgres":  `INSERT INTO "app_meta" ("key", "value") VALUES (?, ?) ON CONFLICT ("key") DO UPDATE SET "value" = excluded."value"`,
		"mysql":     "INSERT INTO `app_meta` (`key`, `value`) VALUES (?, ?) ON DUPLICATE KEY UPDATE `value` = VALUES(`value`)",
		"sqlserver": `MERGE INTO [app_meta] WITH (HOLDLOCK) AS tgt USING (SELECT ? AS [key], ? AS [value]) AS src ON tgt.[key] = src.[key] WHEN MATCHED THEN UPDATE SET tgt.[value] = src.[value] WHEN NOT MATCHED THEN INSERT ([key], [value]) VALUES (src.[key], src.[value]);`,
	}
	for name, d := range dialects() {
		k := name
		if k == "mariadb" {
			k = "mysql"
		}
		if got := d.InsertIgnore("app_meta", cols, keys); got != ignore[k] {
			t.Errorf("%s insert-ignore:\n got %s\nwant %s", name, got, ignore[k])
		}
		if got := d.Upsert("app_meta", cols, keys); got != upsert[k] {
			t.Errorf("%s upsert:\n got %s\nwant %s", name, got, upsert[k])
		}
		// Placeholders survive Rebind with one argument per column.
		re := d.Rebind(d.Upsert("app_meta", cols, keys))
		if n := strings.Count(re, "?") + strings.Count(re, "$") + strings.Count(re, "@p"); n != 2 {
			t.Errorf("%s upsert has %d placeholders: %s", name, n, re)
		}
	}
	// All-key tables (no columns to update) still ignore duplicates.
	if got := (mysqlDialect{}).Upsert("stars", []string{"user_id", "path"}, []string{"user_id", "path"}); !strings.Contains(got, "ON DUPLICATE KEY UPDATE `user_id` = `user_id`") {
		t.Errorf("mysql all-key upsert: %s", got)
	}
}

func TestLikePrefix(t *testing.T) {
	in := `C:\a_b%c!d[e]`
	for name, d := range dialects() {
		want := `C:\a!_b!%c!!d[e]%`
		if name == "sqlserver" {
			want = `C:\a!_b!%c!!d![e]%`
		}
		if got := d.LikePrefix(in); got != want {
			t.Errorf("%s: got %s want %s", name, got, want)
		}
	}
}

func TestReturningID(t *testing.T) {
	q := `INSERT INTO users (username) VALUES (?)`
	want := map[string]struct {
		q  string
		ok bool
	}{
		"sqlite":    {q, false},
		"mysql":     {q, false},
		"mariadb":   {q, false},
		"postgres":  {q + ` RETURNING "id"`, true},
		"sqlserver": {`INSERT INTO users (username) OUTPUT INSERTED.[id] VALUES (?)`, true},
	}
	for name, d := range dialects() {
		got, ok := d.ReturningID(q, "id")
		if got != want[name].q || ok != want[name].ok {
			t.Errorf("%s: got %q %v", name, got, ok)
		}
	}
}

func TestIdentityInsert(t *testing.T) {
	for name, d := range dialects() {
		on := d.IdentityInsert("users", true)
		if (name == "sqlserver") != (on != "") {
			t.Errorf("%s: identity insert %q", name, on)
		}
	}
	if got := (sqlserverDialect{}).IdentityInsert("users", false); got != "SET IDENTITY_INSERT [users] OFF" {
		t.Error(got)
	}
}

func TestConvArgs(t *testing.T) {
	in := []any{true, false, "x", int64(3)}
	out := convArgs(in)
	if out[0] != int64(1) || out[1] != int64(0) || out[2] != "x" || out[3] != int64(3) {
		t.Fatalf("convArgs: %v", out)
	}
	if in[0] != true {
		t.Fatal("caller slice modified")
	}
}

func TestDriversRegistered(t *testing.T) {
	var ids []string
	for _, d := range Drivers() {
		ids = append(ids, d.ID)
		if d.Dialect == nil || d.DSN == nil || d.Location == nil {
			t.Errorf("%s incomplete", d.ID)
		}
		if _, err := migrations.ReadDir("migrations/" + d.Migrations); err != nil {
			t.Errorf("%s: no migrations: %v", d.ID, err)
		}
	}
	if got := strings.Join(ids, ","); got != "sqlite,postgres,mysql,mariadb,sqlserver" {
		t.Fatalf("drivers: %s", got)
	}
}

func TestMigrationSetsAligned(t *testing.T) {
	names := func(dir string) []string {
		es, err := migrations.ReadDir("migrations/" + dir)
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, e := range es {
			out = append(out, strings.SplitN(e.Name(), "_", 2)[0])
		}
		return out
	}
	want := strings.Join(names("sqlite"), ",")
	for _, dir := range []string{"postgres", "mysql", "sqlserver"} {
		if got := strings.Join(names(dir), ","); got != want {
			t.Errorf("%s migration versions %s, sqlite %s", dir, got, want)
		}
	}
}

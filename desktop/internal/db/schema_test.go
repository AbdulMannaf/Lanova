package db

import (
	"context"
	"path/filepath"
	"testing"
)

// TestSchemaMatches checks that Tables (used by backup and data migration)
// describes exactly the tables and columns the SQLite migrations create.
func TestSchemaMatches(t *testing.T) {
	ctx := context.Background()
	d, err := OpenSQLite(ctx, filepath.Join(t.TempDir(), "s.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	rows, err := d.QueryContext(ctx, `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'goose_db_version' ORDER BY name`)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for rows.Next() {
		var n string
		_ = rows.Scan(&n)
		names = append(names, n)
	}
	rows.Close()
	if len(names) != len(Tables) {
		t.Fatalf("database tables %v, schema has %d", names, len(Tables))
	}
	for _, n := range names {
		tb, ok := TableByName(n)
		if !ok {
			t.Fatalf("table %s missing from Tables", n)
		}
		r, err := d.QueryContext(ctx, `SELECT name, type, "notnull", pk FROM pragma_table_info(?) ORDER BY cid`, n)
		if err != nil {
			t.Fatal(err)
		}
		i := 0
		for r.Next() {
			var name, typ string
			var notNull, pk int
			_ = r.Scan(&name, &typ, &notNull, &pk)
			if i >= len(tb.Columns) {
				t.Fatalf("%s: extra column %s", n, name)
			}
			c := tb.Columns[i]
			kind := KindText
			if typ == "INTEGER" {
				kind = KindInt
			}
			nullable := notNull == 0 && pk == 0
			if c.Name != name || c.Kind != kind || c.Nullable != nullable {
				t.Errorf("%s column %d: schema %+v, database %s %s nullable=%v", n, i, c, name, typ, nullable)
			}
			i++
		}
		r.Close()
		if i != len(tb.Columns) {
			t.Errorf("%s: schema has %d columns, database %d", n, len(tb.Columns), i)
		}
	}
	// Every child table comes after its parents.
	order := map[string]int{}
	for i, tb := range Tables {
		order[tb.Name] = i
	}
	fk, err := d.QueryContext(ctx, `SELECT m.name, p."table" FROM sqlite_master m JOIN pragma_foreign_key_list(m.name) p WHERE m.type = 'table'`)
	if err != nil {
		t.Fatal(err)
	}
	defer fk.Close()
	for fk.Next() {
		var child, parent string
		_ = fk.Scan(&child, &parent)
		if order[parent] >= order[child] {
			t.Errorf("%s must come after %s", child, parent)
		}
	}
}

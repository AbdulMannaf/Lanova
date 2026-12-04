package db

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
)

// Column kinds used by backup and data migration. Every engine stores the
// same values: integers (ids, sizes, 0/1 booleans) and text (including RFC 3339
// timestamps and JSON), so copying between engines is lossless.
const (
	KindInt  = "int"
	KindText = "text"
)

// Column of a Lanova table.
type Column struct {
	Name     string
	Kind     string
	Nullable bool
}

// Table of the Lanova schema. Identity tables have a generated "id" column.
type Table struct {
	Name     string
	Identity bool
	Columns  []Column
}

func cols(spec string) []Column {
	var out []Column
	for _, f := range strings.Fields(spec) {
		c := Column{Name: f, Kind: KindText}
		if strings.HasSuffix(c.Name, "?") {
			c.Nullable = true
			c.Name = strings.TrimSuffix(c.Name, "?")
		}
		if strings.HasPrefix(c.Name, "#") {
			c.Kind = KindInt
			c.Name = strings.TrimPrefix(c.Name, "#")
		}
		out = append(out, c)
	}
	return out
}

// Tables is the current schema (latest migration) in foreign-key order:
// parents before children. Keep it in sync with migrations/*; TestSchemaMatches
// checks it against the SQLite database. Notation: #int, text, ?nullable.
var Tables = []Table{
	{Name: "app_meta", Columns: cols("key value")},
	{Name: "activity", Identity: true, Columns: cols("#id at type #user_id? actor message details item_path #item_is_dir ip")},
	{Name: "users", Identity: true, Columns: cols("#id username display_name password_hash #enabled #is_root created_at updated_at password_changed_at? #all_permissions")},
	{Name: "roles", Identity: true, Columns: cols("#id slug name description #builtin created_at")},
	{Name: "role_permissions", Columns: cols("#role_id permission")},
	{Name: "user_roles", Columns: cols("#user_id #role_id")},
	{Name: "user_scopes", Identity: true, Columns: cols("#id #user_id kind path")},
	{Name: "sessions", Identity: true, Columns: cols("#id token_hash csrf_token #user_id ip user_agent created_at last_seen_at expires_at revoked_at?")},
	{Name: "login_attempts", Columns: cols("key #failures last_failure locked_until?")},
	{Name: "blocked_ips", Columns: cols("ip blocked_at")},
	{Name: "stars", Columns: cols("#user_id path")},
	{Name: "trash", Identity: true, Columns: cols("#id #user_id? original_path trash_path name #is_dir #size deleted_at")},
	{Name: "permission_labels", Columns: cols("permission name")},
}

// TableByName returns a table of the current schema.
func TableByName(name string) (*Table, bool) {
	for i := range Tables {
		if Tables[i].Name == name {
			return &Tables[i], true
		}
	}
	return nil, false
}

func (t *Table) column(name string) (Column, bool) {
	for _, c := range t.Columns {
		if c.Name == name {
			return c, true
		}
	}
	return Column{}, false
}

func (t *Table) names() []string {
	out := make([]string, len(t.Columns))
	for i, c := range t.Columns {
		out[i] = c.Name
	}
	return out
}

// TableCount is the number of rows in one table.
type TableCount struct {
	Name string `json:"name"`
	Rows int64  `json:"rows"`
}

// CountRows returns the row count of every Lanova table.
func CountRows(ctx context.Context, q Querier) ([]TableCount, error) {
	out := make([]TableCount, 0, len(Tables))
	for _, t := range Tables {
		var n int64
		if err := q.QueryRowContext(ctx, "SELECT count(*) FROM "+q.Dialect().Quote(t.Name)).Scan(&n); err != nil {
			return nil, fmt.Errorf("count %s: %w", t.Name, err)
		}
		out = append(out, TableCount{Name: t.Name, Rows: n})
	}
	return out, nil
}

// IsEmpty reports whether every Lanova table is empty.
func IsEmpty(ctx context.Context, q Querier) (bool, error) {
	counts, err := CountRows(ctx, q)
	if err != nil {
		return false, err
	}
	for _, c := range counts {
		if c.Rows > 0 {
			return false, nil
		}
	}
	return true, nil
}

// clearTables deletes every row of the Lanova tables (children first). Other
// tables in the database, including goose's version table, are untouched.
func clearTables(ctx context.Context, tx *Tx) error {
	for i := len(Tables) - 1; i >= 0; i-- {
		if _, err := tx.ExecContext(ctx, "DELETE FROM "+tx.d.Quote(Tables[i].Name)); err != nil {
			return fmt.Errorf("clear %s: %w", Tables[i].Name, err)
		}
	}
	return nil
}

// scanTargets returns scan destinations for columns.
func scanTargets(cs []Column) []any {
	out := make([]any, len(cs))
	for i, c := range cs {
		if c.Kind == KindInt {
			out[i] = new(sql.NullInt64)
		} else {
			out[i] = new(sql.NullString)
		}
	}
	return out
}

// plainValues turns scanned Null* values into int64 / string / nil.
func plainValues(dst []any) []any {
	out := make([]any, len(dst))
	for i, v := range dst {
		switch x := v.(type) {
		case *sql.NullInt64:
			if x.Valid {
				out[i] = x.Int64
			}
		case *sql.NullString:
			if x.Valid {
				out[i] = x.String
			}
		}
	}
	return out
}

// tableWriter inserts rows with explicit values (ids included).
type tableWriter struct {
	tx    *Tx
	t     *Table
	stmt  *sql.Stmt
	ident bool
}

func newTableWriter(ctx context.Context, tx *Tx, t *Table, columns []string) (*tableWriter, error) {
	d := tx.d
	quoted := make([]string, len(columns))
	for i, c := range columns {
		quoted[i] = d.Quote(c)
	}
	q := fmt.Sprintf("INSERT INTO %s (%s) VALUES (%s)", d.Quote(t.Name), strings.Join(quoted, ", "), placeholders(len(columns)))
	w := &tableWriter{tx: tx, t: t}
	if t.Identity {
		if s := d.IdentityInsert(t.Name, true); s != "" {
			if _, err := tx.Tx.ExecContext(ctx, s); err != nil {
				return nil, fmt.Errorf("%s: %w", s, err)
			}
			w.ident = true
		}
	}
	stmt, err := tx.Tx.PrepareContext(ctx, d.Rebind(q))
	if err != nil {
		return nil, fmt.Errorf("prepare insert into %s: %w", t.Name, err)
	}
	w.stmt = stmt
	return w, nil
}

func (w *tableWriter) insert(ctx context.Context, vals []any) error {
	_, err := w.stmt.ExecContext(ctx, convArgs(vals)...)
	return err
}

func (w *tableWriter) close(ctx context.Context) error {
	w.stmt.Close()
	if w.ident {
		if _, err := w.tx.Tx.ExecContext(ctx, w.tx.d.IdentityInsert(w.t.Name, false)); err != nil {
			return err
		}
	}
	if w.t.Identity {
		return w.tx.d.ResetIdentity(ctx, w.tx, w.t.Name, "id")
	}
	return nil
}

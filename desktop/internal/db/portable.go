package db

import (
	"bufio"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"time"
)

// Portable logical backup: a gzip'd JSON-lines file that any supported
// database can be restored from.
//
//	{"format":"lanova-backup","formatVersion":1,"schemaVersion":3,"driver":"sqlite","created":"..."}
//	{"table":"users","columns":["id","username",...]}
//	{"r":[1,"root",...]}                      one line per row
//	{"end":"users","rows":1}
//	...                                        every table in foreign-key order
//	{"done":true}
const (
	PortableFormat        = "lanova-backup"
	PortableFormatVersion = 1
	PortableExt           = ".lanova.jsonl.gz"
)

// BackupHeader is the first line of a portable backup.
type BackupHeader struct {
	Format        string `json:"format"`
	FormatVersion int    `json:"formatVersion"`
	SchemaVersion int64  `json:"schemaVersion"`
	Driver        string `json:"driver"`
	Created       string `json:"created"`
}

type backupLine struct {
	Table   string            `json:"table,omitempty"`
	Columns []string          `json:"columns,omitempty"`
	R       []json.RawMessage `json:"r,omitempty"`
	End     string            `json:"end,omitempty"`
	Rows    *int64            `json:"rows,omitempty"`
	Done    bool              `json:"done,omitempty"`
}

// Progress reports table-level progress: done of total tables finished,
// table is the one being processed ("" when finished).
type Progress func(table string, done, total int)

// BackupPortable writes a portable backup of d to dst (which must not exist).
// The source is read inside one transaction for a consistent snapshot where
// the engine provides one.
func (d *DB) BackupPortable(ctx context.Context, dst string) ([]TableCount, error) {
	if _, err := os.Stat(dst); err == nil {
		return nil, fmt.Errorf("backup target %s already exists", dst)
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return nil, err
	}
	tmp := dst + ".tmp"
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return nil, err
	}
	counts, err := d.WritePortable(ctx, f)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		os.Remove(tmp)
		return nil, err
	}
	if err := os.Rename(tmp, dst); err != nil {
		os.Remove(tmp)
		return nil, err
	}
	return counts, nil
}

// WritePortable streams a portable backup of d to w.
func (d *DB) WritePortable(ctx context.Context, w io.Writer) ([]TableCount, error) {
	cur, err := d.migrationVersion(ctx)
	if err != nil {
		return nil, err
	}
	zw := gzip.NewWriter(w)
	bw := bufio.NewWriterSize(zw, 1<<16)
	enc := json.NewEncoder(bw)
	hdr := BackupHeader{Format: PortableFormat, FormatVersion: PortableFormatVersion, SchemaVersion: cur, Driver: d.Driver, Created: time.Now().UTC().Format(time.RFC3339)}
	if err := enc.Encode(hdr); err != nil {
		return nil, err
	}
	tx, err := d.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback() //nolint:errcheck
	var counts []TableCount
	for i := range Tables {
		t := &Tables[i]
		if err := enc.Encode(backupLine{Table: t.Name, Columns: t.names()}); err != nil {
			return nil, err
		}
		var n int64
		err := readTable(ctx, tx, t, func(vals []any) error {
			n++
			raw := make([]json.RawMessage, len(vals))
			for i, v := range vals {
				b, err := json.Marshal(v)
				if err != nil {
					return err
				}
				raw[i] = b
			}
			return enc.Encode(backupLine{R: raw})
		})
		if err != nil {
			return nil, err
		}
		if err := enc.Encode(backupLine{End: t.Name, Rows: &n}); err != nil {
			return nil, err
		}
		counts = append(counts, TableCount{Name: t.Name, Rows: n})
	}
	if err := enc.Encode(backupLine{Done: true}); err != nil {
		return nil, err
	}
	if err := bw.Flush(); err != nil {
		return nil, err
	}
	return counts, zw.Close()
}

func (d *DB) migrationVersion(ctx context.Context) (int64, error) {
	cur, _, err := d.MigrationStatus(ctx)
	return cur, err
}

// readTable streams every row of t (current schema columns) to fn.
func readTable(ctx context.Context, q Querier, t *Table, fn func([]any) error) error {
	quoted := make([]string, len(t.Columns))
	for i, c := range t.Columns {
		quoted[i] = q.Dialect().Quote(c.Name)
	}
	rows, err := q.QueryContext(ctx, "SELECT "+joinComma(quoted)+" FROM "+q.Dialect().Quote(t.Name))
	if err != nil {
		return fmt.Errorf("read %s: %w", t.Name, err)
	}
	defer rows.Close()
	dst := scanTargets(t.Columns)
	for rows.Next() {
		if err := rows.Scan(dst...); err != nil {
			return fmt.Errorf("read %s: %w", t.Name, err)
		}
		if err := fn(plainValues(dst)); err != nil {
			return err
		}
	}
	return rows.Err()
}

func joinComma(s []string) string {
	out := ""
	for i, x := range s {
		if i > 0 {
			out += ", "
		}
		out += x
	}
	return out
}

// ReadBackupHeader returns the header of a portable backup file.
func ReadBackupHeader(path string) (*BackupHeader, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	zr, err := gzip.NewReader(f)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadBackup, err)
	}
	dec := json.NewDecoder(zr)
	var h BackupHeader
	if err := dec.Decode(&h); err != nil || h.Format != PortableFormat {
		return nil, ErrBadBackup
	}
	return &h, nil
}

// RestorePortable replaces every Lanova row in d with the backup read from r,
// in one transaction: on any error (bad file, wrong version, failed
// verification) nothing changes. The backup's schema version must not be newer
// than d's; an older backup restores into the columns it has (newer columns
// take their defaults).
func (d *DB) RestorePortable(ctx context.Context, r io.Reader, progress Progress) ([]TableCount, error) {
	zr, err := gzip.NewReader(r)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadBackup, err)
	}
	dec := json.NewDecoder(bufio.NewReaderSize(zr, 1<<16))
	dec.UseNumber()
	var h BackupHeader
	if err := dec.Decode(&h); err != nil || h.Format != PortableFormat {
		return nil, ErrBadBackup
	}
	if h.FormatVersion > PortableFormatVersion {
		return nil, fmt.Errorf("%w: backup format %d is newer than this Lanova supports", ErrVersionMismatch, h.FormatVersion)
	}
	cur, err := d.migrationVersion(ctx)
	if err != nil {
		return nil, err
	}
	if h.SchemaVersion > cur {
		return nil, fmt.Errorf("%w: the backup has schema version %d, the database %d; update Lanova first", ErrVersionMismatch, h.SchemaVersion, cur)
	}
	tx, err := d.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback() //nolint:errcheck
	if err := clearTables(ctx, tx); err != nil {
		return nil, err
	}
	var (
		w       *tableWriter
		t       *Table
		kinds   []Column
		n       int64
		counts  []TableCount
		done    bool
		ntables int
	)
	for !done {
		var ln backupLine
		if err := dec.Decode(&ln); err != nil {
			if errors.Is(err, io.EOF) {
				return nil, fmt.Errorf("%w: the file is incomplete", ErrBadBackup)
			}
			return nil, fmt.Errorf("%w: %v", ErrBadBackup, err)
		}
		switch {
		case ln.Table != "":
			if w != nil {
				return nil, ErrBadBackup
			}
			var ok bool
			if t, ok = TableByName(ln.Table); !ok {
				return nil, fmt.Errorf("%w: unknown table %q", ErrBadBackup, ln.Table)
			}
			kinds = kinds[:0]
			for _, c := range ln.Columns {
				col, ok := t.column(c)
				if !ok {
					return nil, fmt.Errorf("%w: unknown column %s.%s", ErrBadBackup, t.Name, c)
				}
				kinds = append(kinds, col)
			}
			if progress != nil {
				progress(t.Name, ntables, len(Tables))
			}
			if w, err = newTableWriter(ctx, tx, t, ln.Columns); err != nil {
				return nil, err
			}
			n = 0
		case ln.R != nil:
			if w == nil || len(ln.R) != len(kinds) {
				return nil, ErrBadBackup
			}
			vals, err := decodeRow(ln.R, kinds)
			if err != nil {
				return nil, err
			}
			if err := w.insert(ctx, vals); err != nil {
				return nil, fmt.Errorf("restore %s: %w", t.Name, err)
			}
			n++
		case ln.End != "":
			if w == nil || ln.End != t.Name || ln.Rows == nil || *ln.Rows != n {
				return nil, fmt.Errorf("%w: row count of %s does not match", ErrBadBackup, ln.End)
			}
			if err := w.close(ctx); err != nil {
				return nil, err
			}
			w = nil
			counts = append(counts, TableCount{Name: t.Name, Rows: n})
			ntables++
		case ln.Done:
			done = true
		default:
			return nil, ErrBadBackup
		}
	}
	if err := verifyCounts(ctx, tx, counts); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	if progress != nil {
		progress("", len(Tables), len(Tables))
	}
	return counts, nil
}

func decodeRow(raw []json.RawMessage, cs []Column) ([]any, error) {
	out := make([]any, len(raw))
	for i, r := range raw {
		if string(r) == "null" {
			if !cs[i].Nullable {
				return nil, fmt.Errorf("%w: unexpected null in %s", ErrBadBackup, cs[i].Name)
			}
			continue
		}
		if cs[i].Kind == KindInt {
			var n json.Number
			if err := json.Unmarshal(r, &n); err != nil {
				return nil, fmt.Errorf("%w: %s: %v", ErrBadBackup, cs[i].Name, err)
			}
			v, err := n.Int64()
			if err != nil {
				return nil, fmt.Errorf("%w: %s: %v", ErrBadBackup, cs[i].Name, err)
			}
			out[i] = v
		} else {
			var s string
			if err := json.Unmarshal(r, &s); err != nil {
				return nil, fmt.Errorf("%w: %s: %v", ErrBadBackup, cs[i].Name, err)
			}
			out[i] = s
		}
	}
	return out, nil
}

// verifyCounts compares the row counts in q with want (tables not listed must be empty).
func verifyCounts(ctx context.Context, q Querier, want []TableCount) error {
	got, err := CountRows(ctx, q)
	if err != nil {
		return err
	}
	exp := map[string]int64{}
	for _, c := range want {
		exp[c.Name] = c.Rows
	}
	for _, c := range got {
		if c.Rows != exp[c.Name] {
			return fmt.Errorf("%w: %s has %d rows, expected %d", ErrVerify, c.Name, c.Rows, exp[c.Name])
		}
	}
	return nil
}

// RestoreFile restores d from a portable backup or from a Lanova SQLite
// database file (e.g. a VACUUM INTO backup), replacing every Lanova row in one
// transaction. Works for every driver.
func (d *DB) RestoreFile(ctx context.Context, path string, progress Progress) ([]TableCount, error) {
	if IsSQLiteFile(path) {
		if err := verifySQLite(ctx, path); err != nil {
			return nil, err
		}
		tmpDir, err := os.MkdirTemp("", "lanova-restore-")
		if err != nil {
			return nil, err
		}
		defer os.RemoveAll(tmpDir)
		tmp := filepath.Join(tmpDir, "backup.db")
		if err := copyFile(path, tmp); err != nil {
			return nil, err
		}
		src, err := OpenSQLite(ctx, tmp) // brings an older backup up to the current schema
		if err != nil {
			return nil, err
		}
		defer src.Close()
		return Copy(ctx, src, d, true, progress)
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return d.RestorePortable(ctx, f, progress)
}

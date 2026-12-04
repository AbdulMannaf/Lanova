package db

import (
	"context"
	"fmt"
)

// Copy copies every Lanova table from src to dst in foreign-key order inside
// one dst transaction, resets identity sequences and verifies the row counts
// per table. dst must be migrated to the same schema version as src and be
// empty unless clear is set (then only the Lanova tables are emptied first).
// src is only read, never changed.
func Copy(ctx context.Context, src, dst *DB, clear bool, progress Progress) ([]TableCount, error) {
	sv, err := src.migrationVersion(ctx)
	if err != nil {
		return nil, err
	}
	dv, err := dst.migrationVersion(ctx)
	if err != nil {
		return nil, err
	}
	if sv != dv {
		return nil, fmt.Errorf("%w: source schema %d, target schema %d", ErrVersionMismatch, sv, dv)
	}
	if !clear {
		empty, err := IsEmpty(ctx, dst)
		if err != nil {
			return nil, err
		}
		if !empty {
			return nil, ErrNotEmpty
		}
	}
	rtx, err := src.BeginTx(ctx, nil) // one snapshot of the source where the engine provides it
	if err != nil {
		return nil, err
	}
	defer rtx.Rollback() //nolint:errcheck
	tx, err := dst.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback() //nolint:errcheck
	if clear {
		if err := clearTables(ctx, tx); err != nil {
			return nil, err
		}
	}
	counts := make([]TableCount, 0, len(Tables))
	for i := range Tables {
		t := &Tables[i]
		if progress != nil {
			progress(t.Name, i, len(Tables))
		}
		w, err := newTableWriter(ctx, tx, t, t.names())
		if err != nil {
			return nil, err
		}
		var n int64
		err = readTable(ctx, rtx, t, func(vals []any) error {
			n++
			if err := w.insert(ctx, vals); err != nil {
				return fmt.Errorf("copy %s: %w", t.Name, err)
			}
			return nil
		})
		if err != nil {
			return nil, err
		}
		if err := w.close(ctx); err != nil {
			return nil, err
		}
		counts = append(counts, TableCount{Name: t.Name, Rows: n})
	}
	srcCounts, err := CountRows(ctx, rtx)
	if err != nil {
		return nil, err
	}
	if err := verifyCounts(ctx, tx, srcCounts); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	if err := verifyCounts(ctx, dst, counts); err != nil {
		return nil, err
	}
	if progress != nil {
		progress("", len(Tables), len(Tables))
	}
	return counts, nil
}

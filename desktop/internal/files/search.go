package files

import (
	"context"
	"io/fs"
	"path/filepath"
	"strings"
	"time"

	"lanova/desktop/internal/fsx"
)

// SearchOptions mirror the frontend SearchOptions.
type SearchOptions struct {
	Kinds []string
	Date  string // any | today | week | month | year | older
	Limit int
}

// Search walks the given roots for names containing query (case-insensitive).
// It stops at limit results or when ctx ends (the API applies a time budget),
// skips unreadable folders, hidden entries and Lanova's trash, and never leaves
// the sandbox (links are not followed).
func Search(ctx context.Context, sb *fsx.Sandbox, roots []string, query string, o SearchOptions, starred map[string]bool) ([]Item, bool) {
	q := strings.ToLower(strings.TrimSpace(query))
	if o.Limit <= 0 || o.Limit > 1000 {
		o.Limit = 500
	}
	kinds := map[string]bool{}
	for _, k := range o.Kinds {
		kinds[k] = true
	}
	var out []Item
	truncated := false
	for _, root := range roots {
		_ = filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
			if ctx.Err() != nil || len(out) >= o.Limit {
				truncated = true
				return fs.SkipAll
			}
			if err != nil {
				if d != nil && d.IsDir() {
					return fs.SkipDir
				}
				return nil
			}
			if p == root {
				return nil
			}
			name := d.Name()
			if name == TrashDirName || (len(name) > 1 && name[0] == '.') {
				if d.IsDir() {
					return fs.SkipDir
				}
				return nil
			}
			if q != "" && !strings.Contains(strings.ToLower(name), q) {
				return nil
			}
			if len(kinds) > 0 && !kinds[Kind(name, d.IsDir())] {
				return nil
			}
			info, err := d.Info()
			if err != nil || !matchDate(info.ModTime(), o.Date) {
				return nil
			}
			it := NewItem(sb, p, info, starred)
			if it.Hidden {
				return nil
			}
			out = append(out, it)
			return nil
		})
	}
	return out, truncated
}

func matchDate(t time.Time, f string) bool {
	age := time.Since(t)
	switch f {
	case "today":
		y, m, d := time.Now().Date()
		return !t.Before(time.Date(y, m, d, 0, 0, 0, 0, time.Local))
	case "week":
		return age <= 7*24*time.Hour
	case "month":
		return age <= 31*24*time.Hour
	case "year":
		return age <= 365*24*time.Hour
	case "older":
		return age > 365*24*time.Hour
	}
	return true
}

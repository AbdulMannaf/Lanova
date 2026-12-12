package dups

import (
	"path/filepath"
	"sort"
	"strings"

	"lanova/desktop/internal/fsx"
)

// Large scans (docs/API.md "Duplicate scans", mode "large"): the largest files
// of at least minSize bytes below the chosen folders.

func minSizeOf(mode string, n int64) *int64 {
	if mode != "large" {
		return nil
	}
	return &n
}

// sortLargest orders files by size, largest first, then folder and name.
func sortLargest(fs []file) {
	sort.SliceStable(fs, func(a, b int) bool {
		if fs[a].size != fs[b].size {
			return fs[a].size > fs[b].size
		}
		da, db := strings.ToLower(filepath.Dir(fs[a].path)), strings.ToLower(filepath.Dir(fs[b].path))
		if da != db {
			return da < db
		}
		na, nb := strings.ToLower(filepath.Base(fs[a].path)), strings.ToLower(filepath.Base(fs[b].path))
		if na != nb {
			return na < nb
		}
		return fs[a].path < fs[b].path
	})
}

// keepLargest trims the list to the largest files once it holds twice the
// limit, so memory stays bounded however many large files there are.
func (j *job) keepLargest(fs []file) []file {
	if len(fs) < 2*j.lim.Large {
		return fs
	}
	sortLargest(fs)
	j.update(func(s *Scan) { s.Truncated = true })
	return fs[:j.lim.Large]
}

// diskSet remembers files on disk, so hard links to one file count once.
type diskSet map[string]bool

func (d diskSet) dup(path string) bool {
	k := diskKey(path)
	if k == "" {
		return false
	}
	if d[k] {
		return true
	}
	d[k] = true
	return false
}

func (j *job) large(sb *fsx.Sandbox, roots []string) ([]Group, error) {
	list, err := j.list(sb, roots)
	if err != nil {
		return nil, err
	}
	uniq := list
	sortLargest(uniq)
	if len(uniq) > j.lim.Large {
		uniq = uniq[:j.lim.Large]
		j.update(func(s *Scan) { s.Truncated = true })
	}
	if len(uniq) == 0 {
		return nil, nil
	}
	g := Group{Kind: "largeFile", Items: make([]Entry, len(uniq))}
	for i, f := range uniq {
		g.Items[i] = Entry{Path: f.path, Size: f.size, ModTime: f.mod, Similarity: 100}
	}
	return []Group{g}, nil
}

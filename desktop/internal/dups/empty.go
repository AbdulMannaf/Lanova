package dups

import (
	"os"
	"path/filepath"
	"sort"
	"strings"

	"lanova/desktop/internal/files"
	"lanova/desktop/internal/fsx"
)

// Empty scans (docs/API.md "Duplicate scans", mode "empty"): empty files and
// the topmost empty folders below the chosen folders.

type emptyWalk struct {
	j              *job
	files, folders bool
	roots          map[string]bool
	fileOut        []Entry
	dirOut         []Entry
}

// skipDir reports whether a folder is never entered: other chosen folders,
// Lanova's trash, hidden and dot folders and protected trees. Such folders
// count as content of their parent.
func skipDir(p string, info os.FileInfo) bool {
	name := info.Name()
	return name == files.TrashDirName || strings.HasPrefix(name, ".") || fsx.Hidden(name, info) || fsx.Protection(p) == fsx.ProtectTree
}

func (j *job) empty(roots []string) ([]Group, error) {
	w := &emptyWalk{j: j, roots: map[string]bool{}}
	for _, k := range j.info.Empty {
		w.files = w.files || k == "files"
		w.folders = w.folders || k == "folders"
	}
	for _, r := range roots {
		w.roots[filepath.Clean(r)] = true
	}
	for _, r := range roots {
		// The chosen folder itself is never listed, even when it is empty.
		_, below, err := w.walk(filepath.Clean(r))
		if err != nil {
			return nil, err
		}
		w.addDirs(below)
	}
	var out []Group
	if w.files {
		if g := emptyGroup("emptyFile", w.fileOut); g != nil {
			out = append(out, *g)
		}
	}
	if w.folders {
		if g := emptyGroup("emptyFolder", w.dirOut); g != nil {
			out = append(out, *g)
		}
	}
	return out, nil
}

func emptyGroup(kind string, it []Entry) *Group {
	if len(it) == 0 {
		return nil
	}
	SortByLocation(it)
	return &Group{Kind: kind, Items: it}
}

// SortByLocation orders items by folder, then name.
func SortByLocation(it []Entry) {
	key := func(p string) (string, string) {
		return strings.ToLower(filepath.Dir(p)), strings.ToLower(filepath.Base(p))
	}
	sort.SliceStable(it, func(a, b int) bool {
		da, na := key(it[a].Path)
		db, nb := key(it[b].Path)
		if da != db {
			return da < db
		}
		if na != nb {
			return na < nb
		}
		return it[a].Path < it[b].Path
	})
}

func (w *emptyWalk) addDirs(paths []string) {
	for _, p := range paths {
		if len(w.dirOut) >= w.j.lim.Empty {
			w.j.update(func(s *Scan) { s.Truncated = true })
			return
		}
		info, err := os.Lstat(p)
		if err != nil {
			continue
		}
		w.dirOut = append(w.dirOut, Entry{Path: p, ModTime: info.ModTime(), Similarity: 100, Dir: true})
	}
}

// walk lists dir. It reports whether dir is empty and the topmost empty
// folders below it.
func (w *emptyWalk) walk(dir string) (bool, []string, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		w.j.update(func(s *Scan) { s.Skipped++ })
		return false, nil, nil
	}
	content := false
	var candidates, below []string
	for _, d := range entries {
		if err := w.j.checkpoint(); err != nil {
			return false, nil, err
		}
		p := filepath.Join(dir, d.Name())
		w.j.update(func(s *Scan) { s.Processed++; s.FilesFound++ })
		info, err := d.Info()
		if err != nil {
			w.j.update(func(s *Scan) { s.Skipped++ })
			content = true
			continue
		}
		if !d.IsDir() { // files, links and junctions are content
			content = true
			if w.files && d.Type().IsRegular() && info.Size() == 0 && !strings.HasPrefix(d.Name(), ".") && !fsx.Hidden(d.Name(), info) {
				if len(w.fileOut) >= w.j.lim.Empty {
					w.j.update(func(s *Scan) { s.Truncated = true })
				} else {
					w.fileOut = append(w.fileOut, Entry{Path: p, ModTime: info.ModTime(), Similarity: 100})
				}
			}
			continue
		}
		if w.roots[p] || skipDir(p, info) {
			content = true // walked on its own, or not entered
			continue
		}
		e, sub, err := w.walk(p)
		if err != nil {
			return false, nil, err
		}
		if e {
			candidates = append(candidates, p)
		} else {
			content = true
			below = append(below, sub...)
		}
	}
	// When dir is empty, below is nil and candidates are its direct children,
	// which the caller drops unless dir is a chosen folder.
	return !content, append(candidates, below...), nil
}

// StillEmpty reports whether dir is still an empty folder by the rules of the
// scan: nothing below it is a file, link, junction or a folder it would not enter.
func StillEmpty(dir string) bool {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return false
	}
	for _, d := range entries {
		if !d.IsDir() {
			return false
		}
		p := filepath.Join(dir, d.Name())
		info, err := d.Info()
		if err != nil || skipDir(p, info) || !StillEmpty(p) {
			return false
		}
	}
	return true
}

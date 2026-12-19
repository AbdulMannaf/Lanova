package files

import (
	"context"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
)

// MaxSizeEntries is how many children a size map lists; smaller ones are summed in Other*.
const MaxSizeEntries = 500

// SizeEntry is one direct child of a folder with everything inside it (docs/API.md "Folder sizes").
type SizeEntry struct {
	Path  string `json:"-"`
	ID    string `json:"id"`
	Name  string `json:"name"`
	Type  string `json:"type"` // "file" or "folder"
	Size  int64  `json:"size"`
	Files int64  `json:"files"`
}

// FolderSizes is the JSON FolderSizes: the folder's totals and its children, largest first.
type FolderSizes struct {
	FolderSummary
	Items      []SizeEntry `json:"items"`
	OtherSize  int64       `json:"otherSize"`
	OtherCount int64       `json:"otherCount"`
}

// sizeWalkers is how many top-level folders are measured at once (disks answer several
// directory reads in parallel much faster than one after another).
const sizeWalkers = 8

// Sizes measures every direct child of dir (everything inside each, recursively) for the size
// map. There is no time limit: it stops only when ctx ends (the client went away), then Partial.
// Top-level folders are walked in parallel.
func Sizes(ctx context.Context, dir string) FolderSizes {
	var s FolderSizes
	byChild := map[string]*SizeEntry{}
	list, err := os.ReadDir(dir)
	if err != nil {
		s.Skipped++
		list = nil
	}
	type result struct {
		e                       *SizeEntry
		files, folders, skipped int64
		size                    int64
		partial                 bool
	}
	out := make(chan result)
	sem := make(chan struct{}, sizeWalkers)
	var wg sync.WaitGroup
	for _, d := range list {
		name := d.Name()
		p := filepath.Join(dir, name)
		if d.Type()&fs.ModeSymlink != 0 {
			continue
		}
		if !d.IsDir() {
			if !d.Type().IsRegular() || strings.HasPrefix(name, UploadStagingPrefix) {
				continue
			}
			info, err := d.Info()
			if err != nil {
				s.Skipped++
				continue
			}
			s.Files++
			s.Size += info.Size()
			byChild[name] = &SizeEntry{Path: p, Name: name, Type: "file", Size: info.Size(), Files: 1}
			continue
		}
		s.Folders++
		e := &SizeEntry{Path: p, Name: name, Type: "folder"}
		byChild[name] = e
		wg.Add(1)
		go func() {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			sub := Summarize(ctx, p)
			out <- result{e: e, files: sub.Files, folders: sub.Folders, skipped: sub.Skipped, size: sub.Size, partial: sub.Partial}
		}()
	}
	go func() { wg.Wait(); close(out) }()
	for r := range out {
		r.e.Size, r.e.Files = r.size, r.files
		s.Files += r.files
		s.Folders += r.folders
		s.Skipped += r.skipped
		s.Size += r.size
		s.Partial = s.Partial || r.partial
	}
	s.Items = make([]SizeEntry, 0, len(byChild))
	for _, e := range byChild {
		s.Items = append(s.Items, *e)
	}
	sort.Slice(s.Items, func(i, j int) bool {
		if s.Items[i].Size != s.Items[j].Size {
			return s.Items[i].Size > s.Items[j].Size
		}
		return strings.ToLower(s.Items[i].Name) < strings.ToLower(s.Items[j].Name)
	})
	if len(s.Items) > MaxSizeEntries {
		for _, e := range s.Items[MaxSizeEntries:] {
			s.OtherSize += e.Size
			s.OtherCount++
		}
		s.Items = s.Items[:MaxSizeEntries]
	}
	return s
}

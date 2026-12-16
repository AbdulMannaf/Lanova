package files

import (
	"context"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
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

// Sizes walks dir once, like Summarize, and adds every file to the direct child it is in.
func Sizes(ctx context.Context, dir string) FolderSizes {
	var s FolderSizes
	byChild := map[string]*SizeEntry{}
	n := 0
	_ = filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if n++; n%256 == 0 && ctx.Err() != nil {
			s.Partial = true
			return filepath.SkipAll
		}
		if err != nil {
			if p != dir {
				s.Skipped++
			}
			if d != nil && d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if p == dir || d.Type()&fs.ModeSymlink != 0 {
			return nil
		}
		rel, _ := filepath.Rel(dir, p)
		top := strings.SplitN(rel, string(os.PathSeparator), 2)[0]
		e := byChild[top]
		if d.IsDir() {
			s.Folders++
			if e == nil && top == rel {
				byChild[top] = &SizeEntry{Path: p, Name: top, Type: "folder"}
			}
			return nil
		}
		if !d.Type().IsRegular() || strings.HasPrefix(d.Name(), UploadStagingPrefix) {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			s.Skipped++
			return nil
		}
		s.Files++
		s.Size += info.Size()
		if e == nil {
			e = &SizeEntry{Path: p, Name: top, Type: "file"}
			byChild[top] = e
		}
		e.Size += info.Size()
		e.Files++
		return nil
	})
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

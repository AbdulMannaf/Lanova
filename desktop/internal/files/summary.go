package files

import (
	"context"
	"io/fs"
	"path/filepath"
	"strings"
)

// FolderSummary is the JSON FolderSummary (docs/API.md "Folder summary").
type FolderSummary struct {
	Files   int64 `json:"files"`
	Folders int64 `json:"folders"`
	Size    int64 `json:"size"`
	Skipped int64 `json:"skipped"`
	// Partial is true when the walk stopped early (time limit or the request went away).
	Partial bool `json:"partial"`
}

// Summarize walks dir recursively without following links. Staged uploads are left out.
func Summarize(ctx context.Context, dir string) FolderSummary {
	var s FolderSummary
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
		if p == dir {
			return nil
		}
		switch {
		case d.Type()&fs.ModeSymlink != 0:
			return nil
		case d.IsDir():
			s.Folders++
		case d.Type().IsRegular():
			if strings.HasPrefix(d.Name(), UploadStagingPrefix) {
				return nil
			}
			info, err := d.Info()
			if err != nil {
				s.Skipped++
				return nil
			}
			s.Files++
			s.Size += info.Size()
		}
		return nil
	})
	return s
}

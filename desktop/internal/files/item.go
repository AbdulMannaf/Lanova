package files

import (
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"lanova/desktop/internal/fsx"
)

// Item mirrors frontend FileItem. ItemCount is omitted for folders (computed
// lazily in a later stage) so large directories list immediately.
type Item struct {
	ID         string  `json:"id"`
	Name       string  `json:"name"`
	Type       string  `json:"type"` // file | folder
	MimeType   string  `json:"mimeType,omitempty"`
	Extension  string  `json:"extension,omitempty"`
	Size       int64   `json:"size"`
	ParentID   *string `json:"parentId"`
	ModifiedAt string  `json:"modifiedAt"`
	CreatedAt  string  `json:"createdAt"`
	AccessedAt string  `json:"accessedAt,omitempty"`
	IsStarred  bool    `json:"isStarred"`
	IsShared   bool    `json:"isShared"`
	IsTrashed  bool    `json:"isTrashed,omitempty"`
	TrashedAt  string  `json:"trashedAt,omitempty"`
	ReadOnly   bool    `json:"readOnly,omitempty"`
	ItemCount  *int    `json:"itemCount,omitempty"`
	Location   string  `json:"location,omitempty"`
	Hidden     bool    `json:"hidden,omitempty"`
	// Protected is "item" or "tree" for drives and system locations (see fsx/protect.go).
	Protected string `json:"protected,omitempty"`
}

// TrashDirName is Lanova's trash folder on each volume; never listed.
const TrashDirName = ".lanova-trash"

func ts(t time.Time) string { return t.UTC().Format(time.RFC3339) }

// NewItem builds an Item for path. starred may be nil.
func NewItem(sb *fsx.Sandbox, path string, info fs.FileInfo, starred map[string]bool) Item {
	name := info.Name()
	if sb.IsRoot(path) {
		name = rootName(path)
	}
	created, accessed := fsx.Times(info)
	parent := sb.ParentID(path)
	it := Item{
		ID:         fsx.EncodeID(path),
		Name:       name,
		Type:       "file",
		ParentID:   &parent,
		ModifiedAt: ts(info.ModTime()),
		CreatedAt:  ts(created),
		AccessedAt: ts(accessed),
		IsStarred:  starred[path],
		ReadOnly:   fsx.ReadOnly(info) && !info.IsDir(),
		Hidden:     fsx.Hidden(info.Name(), info),
		Location:   DisplayLocation(sb, path),
		Protected:  fsx.Protection(path),
	}
	if sb.IsRoot(path) && it.Protected == "" {
		it.Protected = fsx.ProtectItem // a user's top-level folder cannot be moved or deleted
	}
	if info.IsDir() {
		it.Type = "folder"
	} else {
		it.Size = info.Size()
		it.Extension = Extension(name)
		it.MimeType = MimeType(name)
	}
	return it
}

// DisplayLocation shows where an item is, relative to the user's top-level
// location ("share\docs"), so restricted users never see host paths above
// their folders. Top-level locations have no location.
func DisplayLocation(sb *fsx.Sandbox, path string) string {
	if sb.IsRoot(path) {
		return ""
	}
	dir := filepath.Dir(path)
	best := ""
	for _, r := range sb.Roots() {
		if rel, err := filepath.Rel(r, dir); err == nil && !strings.HasPrefix(rel, "..") && (best == "" || len(r) > len(best)) {
			best = r
		}
	}
	if best == "" {
		return ""
	}
	rel, _ := filepath.Rel(best, dir)
	if rel == "." {
		return rootName(best)
	}
	return filepath.Join(rootName(best), rel)
}

// rootName labels a top-level location: "Local Disk (C:)" style for drives, folder name otherwise.
func rootName(path string) string {
	vols := fsx.Volumes()
	for _, v := range vols {
		if strings.EqualFold(filepath.Clean(v.MountPath), filepath.Clean(path)) {
			drive := strings.TrimSuffix(v.MountPath, `\`)
			if v.Label != "" {
				if len(drive) == 2 && drive[1] == ':' {
					return v.Label + " (" + drive + ")"
				}
				return v.Label
			}
			if len(drive) == 2 && drive[1] == ':' {
				return drive
			}
			return v.MountPath
		}
	}
	b := filepath.Base(path)
	if b == string(filepath.Separator) || b == "." {
		return path
	}
	return b
}

// Stat returns the Item for one path.
func Stat(sb *fsx.Sandbox, path string, starred map[string]bool) (Item, error) {
	info, err := os.Stat(path)
	if err != nil {
		return Item{}, err
	}
	return NewItem(sb, path, info, starred), nil
}

// Roots lists the user's top-level locations as folders.
func Roots(sb *fsx.Sandbox, starred map[string]bool) []Item {
	out := []Item{}
	for _, r := range sb.Roots() {
		if info, err := os.Stat(r); err == nil {
			out = append(out, NewItem(sb, r, info, starred))
		}
	}
	return out
}

// List returns the children of a folder. Entries that cannot be read (no
// permission, broken links) are skipped; hidden entries only when showHidden.
func List(sb *fsx.Sandbox, dir string, showHidden bool, starred map[string]bool) ([]Item, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	out := make([]Item, 0, len(entries))
	for _, e := range entries {
		if e.Name() == TrashDirName || strings.HasPrefix(e.Name(), UploadStagingPrefix) {
			continue
		}
		p := filepath.Join(dir, e.Name())
		info, err := os.Stat(p) // follows links; broken links are skipped
		if err != nil {
			continue
		}
		if sb.Check(p) != nil { // link pointing outside the user's locations
			continue
		}
		it := NewItem(sb, p, info, starred)
		if it.Hidden && !showHidden {
			continue
		}
		out = append(out, it)
	}
	sort.Slice(out, func(i, j int) bool { return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name) })
	return out, nil
}

// Ancestors returns the folders from the top-level location down to dir (inclusive).
func Ancestors(sb *fsx.Sandbox, dir string, starred map[string]bool) []Item {
	var chain []string
	for p := dir; ; {
		chain = append([]string{p}, chain...)
		if sb.IsRoot(p) {
			break
		}
		parent := filepath.Dir(p)
		if parent == p || sb.Check(parent) != nil {
			break
		}
		p = parent
	}
	out := make([]Item, 0, len(chain))
	for _, p := range chain {
		if it, err := Stat(sb, p, starred); err == nil {
			out = append(out, it)
		}
	}
	return out
}

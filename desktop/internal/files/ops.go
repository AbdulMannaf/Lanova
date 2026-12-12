package files

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"lanova/desktop/internal/fsx"
)

// OpError carries a stable code for the API (translated by the UI).
type OpError struct {
	Code    string // invalid_name, exists, into_itself, not_found, read_only, ...
	Message string
}

func (e *OpError) Error() string { return e.Message }

func opErr(code, format string, a ...any) error {
	return &OpError{Code: code, Message: fmt.Sprintf(format, a...)}
}

// Conflict mirrors frontend MoveConflict.
type Conflict struct {
	ItemID     string `json:"itemId"`
	Name       string `json:"name"`
	ExistingID string `json:"existingId"`
	// Self: a copy into the item's own folder (the item clashes with itself).
	Self bool `json:"self,omitempty"`
}

// ConflictError lists name clashes in the destination.
type ConflictError struct{ Conflicts []Conflict }

func (e *ConflictError) Error() string { return "items with the same name already exist" }

// Validation mirrors frontend MoveValidation.
type Validation struct {
	OK        bool       `json:"ok"`
	Errors    []string   `json:"errors"`
	Conflicts []Conflict `json:"conflicts"`
	Noop      bool       `json:"noop"`
}

// CreateFolder makes a new folder in parent.
func CreateFolder(sb *fsx.Sandbox, parent, name string) (string, error) {
	if !fsx.ValidName(name) {
		return "", opErr("invalid_name", "%q is not a valid name", name)
	}
	p := filepath.Join(parent, name)
	if err := sb.Check(p); err != nil {
		return "", err
	}
	if err := fsx.CheckWriteInto(parent); err != nil {
		return "", err
	}
	if err := os.Mkdir(p, 0o755); err != nil {
		if errors.Is(err, fs.ErrExist) {
			return "", opErr("exists", "%q already exists", name)
		}
		return "", err
	}
	return p, nil
}

// Rename renames an item in place; it never overwrites.
func Rename(sb *fsx.Sandbox, path, newName string) (string, error) {
	if err := fsx.CheckModify(path); err != nil {
		return "", err
	}
	if sb.IsRoot(path) {
		return "", opErr("read_only", "top-level locations cannot be renamed")
	}
	if !fsx.ValidName(newName) {
		return "", opErr("invalid_name", "%q is not a valid name", newName)
	}
	target := filepath.Join(filepath.Dir(path), newName)
	if err := sb.Check(target); err != nil {
		return "", err
	}
	if err := fsx.CheckModify(path); err != nil {
		return "", err
	}
	// Case-only renames are allowed on case-insensitive filesystems.
	if _, err := os.Lstat(target); err == nil && !samePath(target, path) {
		return "", opErr("exists", "%q already exists", newName)
	}
	if err := os.Rename(path, target); err != nil {
		return "", err
	}
	return target, nil
}

// Validate checks a move/copy of sources into dest without changing anything.
func Validate(sb *fsx.Sandbox, sources []string, dest string, mode string) Validation {
	v := Validation{Errors: []string{}, Conflicts: []Conflict{}}
	info, err := os.Stat(dest)
	if err != nil || !info.IsDir() {
		v.Errors = append(v.Errors, "The destination folder does not exist.")
		return v
	}
	noop := true
	for _, src := range sources {
		name := filepath.Base(src)
		if sb.IsRoot(src) && mode == "move" {
			v.Errors = append(v.Errors, fmt.Sprintf("%s is a top-level location and cannot be moved.", name))
			continue
		}
		if mode == "move" && samePath(filepath.Dir(src), dest) {
			continue
		}
		noop = false
		if si, err := os.Stat(src); err == nil && si.IsDir() && isWithin(src, dest) {
			v.Errors = append(v.Errors, fmt.Sprintf("%s cannot be placed inside itself.", name))
			continue
		}
		target := filepath.Join(dest, name)
		if _, err := os.Lstat(target); err == nil {
			self := samePath(target, src)
			if !self || mode == "copy" {
				v.Conflicts = append(v.Conflicts, Conflict{ItemID: fsx.EncodeID(src), Name: name, ExistingID: fsx.EncodeID(target), Self: self})
			}
		}
	}
	v.Noop = noop && len(v.Errors) == 0
	v.OK = len(v.Errors) == 0 && len(v.Conflicts) == 0 && !v.Noop
	return v
}

// Transfer moves or copies sources into dest. The whole selection is validated
// first; resolution "" fails on conflicts, "replace" overwrites (the replaced
// item goes to trash via onReplace), "keepBoth" picks "name (2)".
// Pair is one completed move/copy (used for activity and undo).
type Pair struct{ From, To string }

func Transfer(sb *fsx.Sandbox, sources []string, dest, mode, resolution string, onReplace func(path string) error) ([]Pair, error) {
	return TransferP(sb, sources, dest, mode, resolution, nil, onReplace, nil)
}

// TransferP is Transfer with progress reporting and cancellation (background tasks).
// names (source path -> new name) is used with resolution "rename" only: those
// items are placed under the chosen name; items without an entry keep theirs.
func TransferP(sb *fsx.Sandbox, sources []string, dest, mode, resolution string, names map[string]string, onReplace func(path string) error, pr *Progress) ([]Pair, error) {
	return TransferC(sb, sources, dest, mode, resolution, names, nil, onReplace, pr)
}

// Choice is the answer for one clashing item (docs/API.md "Per-item choices"):
// "replace", "rename" (to Name) or "merge" (a folder into the existing folder;
// Files holds answers for clashing files inside, by slash-separated path
// relative to the folder).
type Choice struct {
	Action string
	Name   string
	Files  map[string]FileChoice
}

// FileChoice answers a clash inside a merged folder: "replace", "rename" (to
// Name, in the same folder) or "skip". Unanswered clashes keep both.
type FileChoice struct {
	Action string
	Name   string
}

// TransferC is TransferP with per-item choices (source path -> Choice). Items
// without a choice follow resolution; with resolution "" an unanswered clash
// is still a conflict, so nothing changes.
func TransferC(sb *fsx.Sandbox, sources []string, dest, mode, resolution string, names map[string]string, choices map[string]Choice, onReplace func(path string) error, pr *Progress) ([]Pair, error) {
	if resolution != "rename" {
		names = nil
	}
	if len(choices) > 0 {
		if names == nil {
			names = map[string]string{}
		}
		for src, ch := range choices {
			switch ch.Action {
			case "rename":
				names[src] = ch.Name
			case "replace", "merge":
			default:
				return nil, opErr("invalid", "unknown choice %q", ch.Action)
			}
			for _, fc := range ch.Files {
				if fc.Action == "rename" && !fsx.ValidName(fc.Name) {
					return nil, opErr("invalid_name", "%q is not a valid name", fc.Name)
				}
			}
		}
	}
	if err := sb.Check(dest); err != nil {
		return nil, err
	}
	if err := fsx.CheckWriteInto(dest); err != nil {
		return nil, err
	}
	if mode == "move" {
		for _, src := range sources {
			if err := fsx.CheckModify(src); err != nil {
				return nil, err
			}
		}
	}
	v := Validate(sb, sources, dest, mode)
	if len(v.Errors) > 0 {
		return nil, opErr("invalid_move", "%s", strings.Join(v.Errors, " "))
	}
	if len(choices) > 0 {
		conflicts, err := renameConflicts(sb, sources, dest, mode, names, v.Conflicts)
		if err != nil {
			return nil, err
		}
		left := []Conflict{}
		for _, c := range conflicts {
			p, _ := fsx.DecodeID(c.ItemID)
			ch, ok := choices[p]
			if ok && (ch.Action == "replace" || ch.Action == "merge") {
				if c.Self {
					return nil, opErr("invalid_move", "An item cannot replace or merge into itself.")
				}
				if ch.Action == "merge" {
					si, e1 := os.Stat(p)
					ti, e2 := os.Stat(filepath.Join(dest, filepath.Base(p)))
					if e1 != nil || e2 != nil || !si.IsDir() || !ti.IsDir() {
						return nil, opErr("invalid_move", "Only a folder can be merged into a folder of the same name.")
					}
				}
				continue
			}
			left = append(left, c)
		}
		if len(left) > 0 && (resolution == "" || resolution == "rename") {
			return nil, &ConflictError{Conflicts: left}
		}
	} else if resolution == "rename" {
		conflicts, err := renameConflicts(sb, sources, dest, mode, names, v.Conflicts)
		if err != nil {
			return nil, err
		}
		if len(conflicts) > 0 {
			return nil, &ConflictError{Conflicts: conflicts}
		}
	} else if len(v.Conflicts) > 0 && resolution == "" {
		return nil, &ConflictError{Conflicts: v.Conflicts}
	}
	if resolution == "replace" {
		for _, c := range v.Conflicts {
			if c.Self {
				return nil, opErr("invalid_move", "An item cannot replace itself.")
			}
		}
	}
	var out []Pair
	for _, src := range sources {
		if err := pr.check(); err != nil {
			return out, err
		}
		name, renamed := names[src]
		if !renamed {
			name = filepath.Base(src)
		}
		if mode == "move" && samePath(filepath.Dir(src), dest) && (!renamed || name == filepath.Base(src)) {
			continue
		}
		target := filepath.Join(dest, name)
		if err := sb.Check(target); err != nil {
			return out, err
		}
		ch := choices[src]
		if ch.Action == "merge" {
			if err := mergeInto(sb, src, target, "", mode, ch.Files, onReplace, pr, &out); err != nil {
				return out, err
			}
			continue
		}
		how := resolution
		if ch.Action == "replace" {
			how = "replace"
		}
		if _, err := os.Lstat(target); err == nil && (!samePath(target, src) || mode == "copy") {
			switch how {
			case "replace":
				if err := fsx.CheckModify(target); err != nil {
					return out, err
				}
				if err := onReplace(target); err != nil {
					return out, err
				}
			default:
				target = UniqueName(target)
			}
		}
		var err error
		if mode == "move" {
			err = MoveP(src, target, pr)
		} else {
			err = CopyP(src, target, pr)
		}
		if err != nil {
			return out, err
		}
		out = append(out, Pair{From: src, To: target})
	}
	return out, nil
}

// mergeInto moves or copies the contents of folder src into the existing folder
// dst. Free names go straight in, folders on both sides are merged, clashing
// files follow files (by path relative to the merged folder): replace (the old
// one goes to onReplace), rename, skip, or keep both when unanswered. A merged
// source folder is removed after a move once it is empty (skipped items stay).
func mergeInto(sb *fsx.Sandbox, src, dst, rel, mode string, files map[string]FileChoice, onReplace func(string) error, pr *Progress, out *[]Pair) error {
	entries, err := os.ReadDir(src)
	if err != nil {
		return err
	}
	for _, e := range entries {
		if e.Name() == TrashDirName {
			continue
		}
		if err := pr.check(); err != nil {
			return err
		}
		s, t := filepath.Join(src, e.Name()), filepath.Join(dst, e.Name())
		r := e.Name()
		if rel != "" {
			r = rel + "/" + e.Name()
		}
		if ti, err := os.Lstat(t); err == nil {
			si, serr := os.Stat(s)
			if serr == nil && si.IsDir() && ti.IsDir() {
				if err := mergeInto(sb, s, t, r, mode, files, onReplace, pr, out); err != nil {
					return err
				}
				continue
			}
			switch fc := files[r]; fc.Action {
			case "skip":
				pr.add(TreeSize([]string{s}))
				continue
			case "replace":
				if err := fsx.CheckModify(t); err != nil {
					return err
				}
				if err := onReplace(t); err != nil {
					return err
				}
			case "rename":
				t = filepath.Join(dst, fc.Name)
				if _, err := os.Lstat(t); err == nil {
					t = UniqueName(t)
				}
			default:
				t = UniqueName(t)
			}
		}
		if err := sb.Check(t); err != nil {
			return err
		}
		if mode == "move" {
			err = MoveP(s, t, pr)
		} else {
			err = CopyP(s, t, pr)
		}
		if err != nil {
			return err
		}
		*out = append(*out, Pair{From: s, To: t})
	}
	if mode == "move" {
		_ = os.Remove(src) // only succeeds when nothing was skipped
	}
	return nil
}

// renameConflicts checks resolution "rename" before anything changes: chosen
// names must be valid and free (also among each other); conflicting items
// without a chosen name stay conflicts.
func renameConflicts(sb *fsx.Sandbox, sources []string, dest, mode string, names map[string]string, base []Conflict) ([]Conflict, error) {
	out := []Conflict{}
	used := map[string]bool{}
	for _, src := range sources {
		if _, ok := names[src]; !ok {
			used[norm(filepath.Join(dest, filepath.Base(src)))] = true
		}
	}
	for _, c := range base {
		p, err := fsx.DecodeID(c.ItemID)
		if err != nil {
			continue
		}
		if _, ok := names[p]; !ok {
			out = append(out, c)
		}
	}
	for _, src := range sources {
		name, ok := names[src]
		if !ok {
			continue
		}
		if !fsx.ValidName(name) {
			return nil, opErr("invalid_name", "%q is not a valid name", name)
		}
		target := filepath.Join(dest, name)
		if err := sb.Check(target); err != nil {
			return nil, err
		}
		_, statErr := os.Lstat(target)
		// A move may change only the case of its own name.
		taken := statErr == nil && !(mode == "move" && samePath(target, src))
		if taken || used[norm(target)] {
			out = append(out, Conflict{ItemID: fsx.EncodeID(src), Name: name, ExistingID: fsx.EncodeID(target)})
		}
		used[norm(target)] = true
	}
	return out, nil
}

// Move renames, or copies then removes across volumes.
func Move(src, dst string) error { return MoveP(src, dst, nil) }

// MoveP is Move with progress: a rename counts the whole size at once.
func MoveP(src, dst string, pr *Progress) error {
	size := int64(0)
	if pr != nil {
		size = TreeSize([]string{src})
	}
	if err := os.Rename(src, dst); err == nil {
		pr.add(size)
		return nil
	} else if !isCrossDevice(err) {
		return err
	}
	if err := CopyP(src, dst, pr); err != nil {
		_ = os.RemoveAll(dst)
		return err
	}
	return os.RemoveAll(src)
}

// Copy copies a file or folder tree. Files are written to a temp name and
// renamed into place, so an interrupted copy never leaves a half file under
// the final name. Modification times are preserved.
func Copy(src, dst string) error { return CopyP(src, dst, nil) }

// CopyP is Copy with progress (bytes) and cancellation between 1 MiB blocks.
func CopyP(src, dst string, pr *Progress) error {
	if err := pr.check(); err != nil {
		return err
	}
	info, err := os.Lstat(src)
	if err != nil {
		return err
	}
	if info.Mode()&fs.ModeSymlink != 0 {
		// Copy the link target's content (links are resolved by the sandbox check).
		if info, err = os.Stat(src); err != nil {
			return err
		}
	}
	if !info.IsDir() {
		return copyFile(src, dst, info, pr)
	}
	if err := os.Mkdir(dst, 0o755); err != nil {
		return err
	}
	entries, err := os.ReadDir(src)
	if err != nil {
		return err
	}
	for _, e := range entries {
		if e.Name() == TrashDirName {
			continue
		}
		if err := CopyP(filepath.Join(src, e.Name()), filepath.Join(dst, e.Name()), pr); err != nil {
			return err
		}
	}
	_ = os.Chtimes(dst, info.ModTime(), info.ModTime())
	return nil
}

func copyFile(src, dst string, info fs.FileInfo, pr *Progress) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	tmp := dst + ".lanova-part"
	out, err := os.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, info.Mode().Perm()|0o200)
	if err != nil {
		return err
	}
	if err := copyBlocks(out, in, pr); err != nil {
		out.Close()
		os.Remove(tmp)
		return err
	}
	if err := out.Close(); err != nil {
		os.Remove(tmp)
		return err
	}
	_ = os.Chtimes(tmp, info.ModTime(), info.ModTime())
	if err := os.Rename(tmp, dst); err != nil {
		os.Remove(tmp)
		return err
	}
	return nil
}

// UniqueName returns "name (2).ext", "name (3).ext"… for the first free path.
func UniqueName(path string) string {
	dir, base := filepath.Split(path)
	ext := filepath.Ext(base)
	if info, err := os.Stat(path); err == nil && info.IsDir() {
		ext = ""
	}
	stem := strings.TrimSuffix(base, ext)
	for n := 2; ; n++ {
		c := filepath.Join(dir, fmt.Sprintf("%s (%d)%s", stem, n, ext))
		if _, err := os.Lstat(c); errors.Is(err, fs.ErrNotExist) {
			return c
		}
	}
}

// Paths compare case-insensitively on Windows only.
func norm(p string) string {
	p = filepath.Clean(p)
	if runtime.GOOS == "windows" {
		return strings.ToLower(p)
	}
	return p
}

func isWithin(root, path string) bool {
	r := norm(root) + string(filepath.Separator)
	return strings.HasPrefix(norm(path)+string(filepath.Separator), r)
}

func samePath(a, b string) bool { return norm(a) == norm(b) }

// Progress reports work done by long operations and lets them be cancelled.
// A nil *Progress is valid and does nothing.
type Progress struct {
	Add   func(n int64)
	Check func() error // non-nil error = stop (cancelled)
}

func (p *Progress) add(n int64) {
	if p != nil && p.Add != nil {
		p.Add(n)
	}
}

func (p *Progress) check() error {
	if p != nil && p.Check != nil {
		return p.Check()
	}
	return nil
}

// copyBlocks copies in 1 MiB blocks, reporting each and stopping when cancelled.
func copyBlocks(w io.Writer, r io.Reader, pr *Progress) error {
	if pr == nil {
		_, err := io.Copy(w, r)
		return err
	}
	buf := make([]byte, 1<<20)
	for {
		if err := pr.check(); err != nil {
			return err
		}
		n, err := r.Read(buf)
		if n > 0 {
			if _, werr := w.Write(buf[:n]); werr != nil {
				return werr
			}
			pr.add(int64(n))
		}
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
	}
}

// TreeSize is the total size of the files below paths (links are not followed,
// Lanova's trash folders are skipped).
func TreeSize(paths []string) int64 {
	var n int64
	for _, p := range paths {
		_ = filepath.WalkDir(p, func(_ string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			if d.IsDir() && d.Name() == TrashDirName {
				return fs.SkipDir
			}
			if d.Type().IsRegular() {
				if info, err := d.Info(); err == nil {
					n += info.Size()
				}
			}
			return nil
		})
	}
	return n
}

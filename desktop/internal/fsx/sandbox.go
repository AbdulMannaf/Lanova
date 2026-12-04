package fsx

import (
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// RootID is the virtual top-level folder listing a user's accessible locations.
const RootID = "root"

// Errors returned by the sandbox.
var (
	ErrOutsideScope = errors.New("this location is outside your accessible folders")
	ErrInvalidID    = errors.New("invalid item id")
)

// EncodeID turns an absolute path into an opaque, URL-safe item id (ADR-11).
func EncodeID(path string) string {
	return "p" + base64.RawURLEncoding.EncodeToString([]byte(filepath.Clean(path)))
}

// DecodeID returns the absolute path of an item id.
func DecodeID(id string) (string, error) {
	if !strings.HasPrefix(id, "p") {
		return "", ErrInvalidID
	}
	b, err := base64.RawURLEncoding.DecodeString(id[1:])
	if err != nil || len(b) == 0 || strings.ContainsRune(string(b), 0) {
		return "", ErrInvalidID
	}
	p := string(b)
	if !filepath.IsAbs(p) || filepath.Clean(p) != p {
		return "", ErrInvalidID
	}
	return p, nil
}

// Sandbox confines paths to a user's accessible locations.
type Sandbox struct {
	all   bool
	roots []string // cleaned scope roots as configured
	real  []string // the same roots with symlinks/junctions resolved
}

// NewSandbox builds a sandbox. all = access to every drive/volume; otherwise
// only below the given folder/drive roots. Missing roots are ignored.
func NewSandbox(all bool, roots []string) *Sandbox {
	s := &Sandbox{all: all}
	if all {
		for _, v := range Volumes() {
			s.roots = append(s.roots, v.MountPath)
			s.real = append(s.real, v.MountPath)
		}
		return s
	}
	for _, r := range roots {
		r = filepath.Clean(r)
		real, err := realPath(r)
		if err != nil {
			continue
		}
		s.roots = append(s.roots, r)
		s.real = append(s.real, real)
	}
	return s
}

// Roots returns the top-level locations (drive roots or scope folders).
func (s *Sandbox) Roots() []string { return append([]string(nil), s.roots...) }

// IsRoot reports whether path is one of the top-level locations.
func (s *Sandbox) IsRoot(path string) bool {
	for _, r := range s.roots {
		if samePath(r, path) {
			return true
		}
	}
	return false
}

// Check verifies that path (existing or to be created) is inside an accessible
// location. Symbolic links and junctions are resolved first, so a link inside an
// allowed folder that points elsewhere is refused.
func (s *Sandbox) Check(path string) error {
	if !filepath.IsAbs(path) || filepath.Clean(path) != path {
		return ErrOutsideScope
	}
	if s.all {
		return nil
	}
	real, err := resolveExisting(path)
	if err != nil {
		return ErrOutsideScope
	}
	for i := range s.roots {
		if within(s.roots[i], path) && within(s.real[i], real) {
			return nil
		}
	}
	return ErrOutsideScope
}

// Resolve decodes an id and checks it against the sandbox.
func (s *Sandbox) Resolve(id string) (string, error) {
	p, err := DecodeID(id)
	if err != nil {
		return "", err
	}
	if err := s.Check(p); err != nil {
		return "", err
	}
	return p, nil
}

// ParentID is the id of the parent folder, or RootID for top-level locations.
func (s *Sandbox) ParentID(path string) string {
	if s.IsRoot(path) {
		return RootID
	}
	parent := filepath.Dir(path)
	if parent == path {
		return RootID
	}
	return EncodeID(parent)
}

// resolveExisting resolves links/junctions for path, or for its nearest
// existing ancestor when path does not exist yet (new folder, upload target).
func resolveExisting(path string) (string, error) {
	rest := ""
	p := path
	for {
		real, err := realPath(p)
		if err == nil {
			return filepath.Join(real, rest), nil
		}
		if !errors.Is(err, os.ErrNotExist) {
			return "", err
		}
		parent := filepath.Dir(p)
		if parent == p {
			return "", err
		}
		rest = filepath.Join(filepath.Base(p), rest)
		p = parent
	}
}

// within reports whether path equals root or lies below it.
func within(root, path string) bool {
	root, path = filepath.Clean(root), filepath.Clean(path)
	if runtime.GOOS == "windows" {
		root, path = strings.ToLower(root), strings.ToLower(path)
	}
	if root == path {
		return true
	}
	if !strings.HasSuffix(root, string(filepath.Separator)) {
		root += string(filepath.Separator)
	}
	return strings.HasPrefix(path, root)
}

func samePath(a, b string) bool {
	a, b = filepath.Clean(a), filepath.Clean(b)
	if runtime.GOOS == "windows" {
		return strings.EqualFold(a, b)
	}
	return a == b
}

// ValidName rejects names that are empty, reserved, or contain separators or
// characters invalid on Windows (applied on every OS so files stay portable).
func ValidName(name string) bool {
	n := strings.TrimSpace(name)
	// Trailing spaces/dots are silently dropped by Windows, so they are refused everywhere.
	if n == "" || n == "." || n == ".." || len(name) > 255 || strings.TrimRight(name, " .") != name {
		return false
	}
	if strings.ContainsAny(name, `\/:*?"<>|`) || strings.ContainsRune(name, 0) {
		return false
	}
	for _, r := range name {
		if r < 32 {
			return false
		}
	}
	if runtime.GOOS == "windows" {
		base := strings.ToUpper(strings.SplitN(name, ".", 2)[0])
		switch base {
		case "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
			"LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9":
			return false
		}
	}
	return true
}

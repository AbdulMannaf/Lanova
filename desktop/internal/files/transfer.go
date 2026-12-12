package files

import (
	"archive/zip"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime/multipart"
	"os"
	"path/filepath"
	"strings"

	"lanova/desktop/internal/fsx"
)

// WriteZip streams the given files/folders into a zip archive (no temp file,
// constant memory). Folder contents keep their relative paths; links are not
// followed outside the sandbox.
func WriteZip(w io.Writer, sb *fsx.Sandbox, paths []string) error {
	zw := zip.NewWriter(w)
	for _, root := range paths {
		base := filepath.Dir(root)
		err := filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil // skip unreadable entries
			}
			if d.Name() == TrashDirName {
				return fs.SkipDir
			}
			if sb.Check(p) != nil {
				if d.IsDir() {
					return fs.SkipDir
				}
				return nil
			}
			rel, _ := filepath.Rel(base, p)
			name := filepath.ToSlash(rel)
			info, err := d.Info()
			if err != nil {
				return nil
			}
			hdr, err := zip.FileInfoHeader(info)
			if err != nil {
				return nil
			}
			hdr.Name = name
			if d.IsDir() {
				hdr.Name += "/"
				_, err := zw.CreateHeader(hdr)
				return err
			}
			hdr.Method = zip.Deflate
			if Kind(name, false) == "image" || Kind(name, false) == "video" || Kind(name, false) == "audio" || Kind(name, false) == "archive" {
				hdr.Method = zip.Store // already compressed
			}
			f, err := os.Open(p)
			if err != nil {
				return nil
			}
			defer f.Close()
			zf, err := zw.CreateHeader(hdr)
			if err != nil {
				return err
			}
			_, err = io.Copy(zf, f)
			return err
		})
		if err != nil {
			return err
		}
	}
	return zw.Close()
}

// UploadLimits bound a single upload request.
type UploadLimits struct {
	MaxFileBytes int64 // 0 = unlimited
}

// SaveUpload streams one multipart file part into dir. relName may contain
// "/" for folder uploads (each segment is validated). Data goes to a temp file
// that is renamed into place only when complete; existing names get "name (2)".
func SaveUpload(sb *fsx.Sandbox, dir string, part *multipart.Part, relName string, lim UploadLimits) (string, error) {
	target, err := UploadTarget(sb, dir, relName)
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return "", err
	}
	tmp, err := os.CreateTemp(filepath.Dir(target), UploadStagingPrefix+"*")
	if err != nil {
		return "", err
	}
	var src io.Reader = part
	if lim.MaxFileBytes > 0 {
		src = io.LimitReader(part, lim.MaxFileBytes+1)
	}
	n, err := io.Copy(tmp, src)
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err == nil && lim.MaxFileBytes > 0 && n > lim.MaxFileBytes {
		err = opErr("too_large", "the file is larger than the allowed upload size")
	}
	if err != nil {
		os.Remove(tmp.Name())
		return "", err
	}
	return PlaceUpload(sb, dir, relName, tmp.Name(), nil)
}

// UploadStagingPrefix names staged upload data; listings never show these files.
const UploadStagingPrefix = ".lanova-upload-"

// UploadTarget validates relName (segments separated by "/") below dir and
// returns the intended path. Nothing is created.
func UploadTarget(sb *fsx.Sandbox, dir, relName string) (string, error) {
	segs := strings.Split(strings.ReplaceAll(relName, `\`, "/"), "/")
	var clean []string
	for _, s := range segs {
		if s == "" || s == "." {
			continue
		}
		if !fsx.ValidName(s) {
			return "", opErr("invalid_name", "%q is not a valid name", s)
		}
		clean = append(clean, s)
	}
	if len(clean) == 0 {
		return "", opErr("invalid_name", "missing file name")
	}
	target := filepath.Join(append([]string{dir}, clean...)...)
	if err := sb.Check(target); err != nil {
		return "", err
	}
	// The nearest existing folder must be writable.
	parent := filepath.Dir(target)
	for parent != dir {
		if _, err := os.Stat(parent); err == nil {
			break
		}
		parent = filepath.Dir(parent)
	}
	if err := fsx.CheckWriteInto(parent); err != nil {
		return "", err
	}
	return target, nil
}

// PlaceUpload moves a fully staged file into place below dir: missing folders
// are created and a taken name gets "name (2)". The staged file is removed on
// failure. Staging on another device falls back to a copy.
func PlaceUpload(sb *fsx.Sandbox, dir, relName, staged string, replace func(path string) error) (string, error) {
	target, err := UploadTarget(sb, dir, relName)
	if err == nil {
		err = os.MkdirAll(filepath.Dir(target), 0o755)
	}
	if err != nil {
		os.Remove(staged)
		return "", err
	}
	if info, err := os.Lstat(target); err == nil {
		// Replace only a file (moved away by replace, e.g. to Trash); a folder is never replaced.
		if replace == nil || info.IsDir() {
			target = UniqueName(target)
		} else if err := replace(target); err != nil {
			os.Remove(staged)
			return "", err
		}
	}
	if err := os.Rename(staged, target); err != nil {
		if cerr := copyStaged(staged, target); cerr != nil {
			os.Remove(staged)
			return "", err
		}
		os.Remove(staged)
	}
	return target, nil
}

func copyStaged(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		os.Remove(dst)
		return err
	}
	if err := out.Close(); err != nil {
		os.Remove(dst)
		return err
	}
	return nil
}

// IsNotFound / IsPermission classify OS errors for HTTP status codes.
func IsNotFound(err error) bool { return errors.Is(err, fs.ErrNotExist) }

func IsPermission(err error) bool { return errors.Is(err, fs.ErrPermission) }

// Describe gives a short English message for OS errors (logged, and the UI's fallback text).
func Describe(err error) string {
	switch {
	case IsNotFound(err):
		return "The item no longer exists."
	case IsPermission(err):
		return "The operating system denied access to this item."
	}
	var pe *fs.PathError
	if errors.As(err, &pe) {
		return fmt.Sprintf("%s failed: %v", pe.Op, pe.Err)
	}
	return err.Error()
}

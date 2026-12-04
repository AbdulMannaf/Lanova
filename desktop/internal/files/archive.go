package files

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"errors"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"

	"lanova/desktop/internal/fsx"
)

// Archive extraction and compression for background tasks (docs/API.md
// "Background tasks"). Extraction never writes outside the target folder.

var (
	ErrUnsupportedArchive = &OpError{Code: "unsupported_archive", Message: "this type of archive cannot be extracted"}
	ErrBadArchive         = &OpError{Code: "bad_archive", Message: "the archive is damaged or contains unsafe paths"}
	ErrNoSpace            = &OpError{Code: "no_space", Message: "there is not enough free space for the extracted files"}
)

// FreeSpace reports the free bytes of the volume holding dir (replaceable in tests).
var FreeSpace = func(dir string) (uint64, bool) {
	v, ok := fsx.VolumeFor(dir, fsx.Volumes())
	return v.FreeBytes, ok
}

// ArchiveKind recognises supported archives by name: zip, tar, tgz, gz or "".
func ArchiveKind(name string) string {
	n := strings.ToLower(name)
	switch {
	case strings.HasSuffix(n, ".zip"):
		return "zip"
	case strings.HasSuffix(n, ".tar.gz"), strings.HasSuffix(n, ".tgz"):
		return "tgz"
	case strings.HasSuffix(n, ".tar"):
		return "tar"
	case strings.HasSuffix(n, ".gz"):
		return "gz"
	}
	return ""
}

// ArchiveFolderName is the folder an archive extracts into: its name without the archive suffix.
func ArchiveFolderName(name string) string {
	n := strings.ToLower(name)
	for _, s := range []string{".tar.gz", ".tgz", ".zip", ".tar", ".gz"} {
		if strings.HasSuffix(n, s) && len(name) > len(s) {
			return name[:len(name)-len(s)]
		}
	}
	return name + " (extracted)"
}

// safeName cleans an entry name and refuses anything that could leave the target.
func safeName(name string) (string, error) {
	n := strings.ReplaceAll(name, "\\", "/")
	if n == "" || strings.HasPrefix(n, "/") || strings.ContainsRune(n, 0) || (len(n) > 1 && n[1] == ':') {
		return "", ErrBadArchive
	}
	for _, part := range strings.Split(n, "/") {
		if part == ".." {
			return "", ErrBadArchive
		}
	}
	clean := path.Clean(n)
	if clean == "." {
		return "", nil
	}
	if !filepath.IsLocal(filepath.FromSlash(clean)) {
		return "", ErrBadArchive
	}
	return clean, nil
}

type entry struct {
	name string // cleaned, slash-separated
	dir  bool
	size int64
	open func() (io.ReadCloser, error)
	mode fs.FileMode
}

// Extract unpacks archive into target (created, must not exist) and returns its path.
// total is set as soon as the uncompressed size is known.
func Extract(archive, target string, pr *Progress, total func(int64)) error {
	kind := ArchiveKind(filepath.Base(archive))
	if kind == "" {
		return ErrUnsupportedArchive
	}
	if kind == "zip" {
		zr, err := zip.OpenReader(archive)
		if err != nil {
			return ErrBadArchive
		}
		defer zr.Close()
		var list []entry
		var sum int64
		for _, f := range zr.File {
			m := f.Mode()
			if !m.IsDir() && !m.IsRegular() {
				continue // links and special files are skipped
			}
			list = append(list, entry{name: f.Name, dir: m.IsDir(), size: int64(f.UncompressedSize64), open: f.Open, mode: m})
			sum += int64(f.UncompressedSize64)
		}
		return writeEntries(target, list, sum, pr, total)
	}
	f, err := os.Open(archive)
	if err != nil {
		return err
	}
	defer f.Close()
	var r io.Reader = f
	if kind == "tgz" || kind == "gz" {
		gz, err := gzip.NewReader(f)
		if err != nil {
			return ErrBadArchive
		}
		defer gz.Close()
		r = gz
	}
	if kind == "gz" {
		name := strings.TrimSuffix(filepath.Base(archive), filepath.Ext(archive))
		info, _ := f.Stat()
		est := int64(0)
		if info != nil {
			est = info.Size()
		}
		return writeEntries(target, []entry{{name: name, size: est, open: func() (io.ReadCloser, error) { return io.NopCloser(r), nil }, mode: 0o644}}, 0, pr, total)
	}
	// TAR is a stream: entries are written as they are read; the size check uses
	// the archive size as a lower bound.
	if err := os.Mkdir(target, 0o755); err != nil {
		return err
	}
	if info, err := f.Stat(); err == nil {
		if free, ok := FreeSpace(filepath.Dir(target)); ok && uint64(info.Size()) > free {
			return ErrNoSpace
		}
	}
	tr := tar.NewReader(r)
	for {
		h, err := tr.Next()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return ErrBadArchive
		}
		e := entry{name: h.Name, size: h.Size, mode: fs.FileMode(h.Mode).Perm()}
		switch h.Typeflag {
		case tar.TypeDir:
			e.dir = true
		case tar.TypeReg, tar.TypeRegA:
			e.open = func() (io.ReadCloser, error) { return io.NopCloser(tr), nil }
		default:
			continue
		}
		total(-h.Size) // negative: grow the total as entries appear
		if err := writeEntry(target, e, pr); err != nil {
			return err
		}
	}
}

func writeEntries(target string, list []entry, sum int64, pr *Progress, total func(int64)) error {
	if sum > 0 {
		if free, ok := FreeSpace(filepath.Dir(target)); ok && uint64(sum) > free {
			return ErrNoSpace
		}
		total(sum)
	}
	for _, e := range list {
		if _, err := safeName(e.name); err != nil {
			return err // refuse the whole archive before writing anything
		}
	}
	if err := os.Mkdir(target, 0o755); err != nil {
		return err
	}
	for _, e := range list {
		if sum == 0 {
			total(-e.size)
		}
		if err := writeEntry(target, e, pr); err != nil {
			return err
		}
	}
	return nil
}

func writeEntry(target string, e entry, pr *Progress) error {
	name, err := safeName(e.name)
	if err != nil {
		return err
	}
	if name == "" {
		return nil
	}
	dst := filepath.Join(target, filepath.FromSlash(name))
	if e.dir {
		return os.MkdirAll(dst, 0o755)
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	if _, err := os.Lstat(dst); err == nil {
		dst = UniqueName(dst) // the same name twice in one archive
	}
	rc, err := e.open()
	if err != nil {
		return ErrBadArchive
	}
	defer rc.Close()
	perm := e.mode.Perm() | 0o600
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, perm&0o777)
	if err != nil {
		return err
	}
	if err := copyBlocks(out, rc, pr); err != nil {
		out.Close()
		os.Remove(dst)
		if errors.Is(err, zip.ErrChecksum) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, gzip.ErrChecksum) {
			return ErrBadArchive
		}
		return err
	}
	return out.Close()
}

// Compress writes the given files and folders into a new ZIP file (removed again on failure).
func Compress(sources []string, zipPath string, pr *Progress) (err error) {
	f, err := os.OpenFile(zipPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			f.Close()
			os.Remove(zipPath)
		}
	}()
	zw := zip.NewWriter(f)
	for _, src := range sources {
		base := filepath.Dir(src)
		err = filepath.WalkDir(src, func(p string, d fs.DirEntry, werr error) error {
			if werr != nil {
				return werr
			}
			if p == zipPath || (d.IsDir() && d.Name() == TrashDirName) {
				if d.IsDir() {
					return fs.SkipDir
				}
				return nil
			}
			rel, _ := filepath.Rel(base, p)
			name := filepath.ToSlash(rel)
			info, err := d.Info()
			if err != nil {
				return err
			}
			if d.IsDir() {
				h := &zip.FileHeader{Name: name + "/", Modified: info.ModTime()}
				h.SetMode(fs.ModeDir | 0o755)
				_, err := zw.CreateHeader(h)
				return err
			}
			if !d.Type().IsRegular() {
				return nil // links are skipped
			}
			h, err := zip.FileInfoHeader(info)
			if err != nil {
				return err
			}
			h.Name, h.Method = name, zip.Deflate
			w, err := zw.CreateHeader(h)
			if err != nil {
				return err
			}
			in, err := os.Open(p)
			if err != nil {
				return err
			}
			defer in.Close()
			return copyBlocks(w, in, pr)
		})
		if err != nil {
			return err
		}
	}
	if err = zw.Close(); err != nil {
		return err
	}
	return f.Close()
}

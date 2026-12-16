package files

import (
	"archive/tar"
	"archive/zip"
	"compress/flate"
	"compress/gzip"
	"errors"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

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

// Archive formats Compress can write.
const (
	FormatZip = "zip"
	FormatTar = "tar"
	FormatTgz = "tgz"
)

// Compression levels Compress accepts. TAR is never compressed, whatever the level.
const (
	LevelStore  = "store"  // no compression
	LevelFast   = "fast"   // fastest deflate
	LevelNormal = "normal" // deflate's default (also "")
	LevelMax    = "max"    // smallest output
)

// FlateLevel is the deflate level of a compression level, ok = false for an unknown level.
func FlateLevel(level string) (lvl int, ok bool) {
	switch level {
	case LevelStore:
		return flate.NoCompression, true
	case LevelFast:
		return flate.BestSpeed, true
	case LevelNormal, "":
		return flate.DefaultCompression, true
	case LevelMax:
		return flate.BestCompression, true
	}
	return 0, false
}

// FormatExt is the file extension of an archive format ("" = unknown format).
func FormatExt(format string) string {
	switch format {
	case FormatZip:
		return ".zip"
	case FormatTar:
		return ".tar"
	case FormatTgz:
		return ".tar.gz"
	}
	return ""
}

// archiveWriter adds folders and files to an archive in one format.
type archiveWriter interface {
	dir(name string, info fs.FileInfo) error
	file(name string, info fs.FileInfo) (io.Writer, error)
	close() error
}

type zipOut struct {
	zw    *zip.Writer
	store bool // files are stored without compression
}

func (z zipOut) dir(name string, info fs.FileInfo) error {
	h := &zip.FileHeader{Name: name + "/", Modified: info.ModTime()}
	h.SetMode(fs.ModeDir | 0o755)
	_, err := z.zw.CreateHeader(h)
	return err
}

func (z zipOut) file(name string, info fs.FileInfo) (io.Writer, error) {
	h, err := zip.FileInfoHeader(info)
	if err != nil {
		return nil, err
	}
	h.Name, h.Method = name, zip.Deflate
	if z.store {
		h.Method = zip.Store
	}
	return z.zw.CreateHeader(h)
}

func (z zipOut) close() error { return z.zw.Close() }

type tarOut struct {
	tw *tar.Writer
	gz *gzip.Writer
}

func (t tarOut) dir(name string, info fs.FileInfo) error {
	return t.tw.WriteHeader(&tar.Header{Typeflag: tar.TypeDir, Name: name + "/", Mode: 0o755, ModTime: info.ModTime(), Format: tar.FormatPAX})
}

func (t tarOut) file(name string, info fs.FileInfo) (io.Writer, error) {
	err := t.tw.WriteHeader(&tar.Header{Typeflag: tar.TypeReg, Name: name, Mode: int64(info.Mode().Perm() | 0o600), Size: info.Size(), ModTime: info.ModTime(), Format: tar.FormatPAX})
	return t.tw, err
}

func (t tarOut) close() error {
	if err := t.tw.Close(); err != nil {
		return err
	}
	if t.gz != nil {
		return t.gz.Close()
	}
	return nil
}

// Compress writes the given files and folders into a new archive (removed again on failure).
// format is FormatZip (deflate), FormatTar or FormatTgz; level is one of the Level values
// ("" = normal) and applies to ZIP and TAR.GZ; names are UTF-8.
func Compress(sources []string, outPath, format, level string, pr *Progress) (err error) {
	if FormatExt(format) == "" {
		return opErr("invalid", "unsupported archive format %q", format)
	}
	lvl, ok := FlateLevel(level)
	if !ok {
		return opErr("invalid", "unsupported compression level %q", level)
	}
	f, err := os.OpenFile(outPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			f.Close()
			os.Remove(outPath)
		}
	}()
	var aw archiveWriter
	switch format {
	case FormatZip:
		zw := zip.NewWriter(f)
		if lvl != flate.DefaultCompression && lvl != flate.NoCompression {
			zw.RegisterCompressor(zip.Deflate, func(w io.Writer) (io.WriteCloser, error) { return flate.NewWriter(w, lvl) })
		}
		aw = zipOut{zw: zw, store: lvl == flate.NoCompression}
	case FormatTar:
		aw = tarOut{tw: tar.NewWriter(f)}
	default:
		gz, gerr := gzip.NewWriterLevel(f, lvl)
		if gerr != nil {
			return gerr
		}
		aw = tarOut{tw: tar.NewWriter(gz), gz: gz}
	}
	for _, src := range sources {
		base := filepath.Dir(src)
		err = filepath.WalkDir(src, func(p string, d fs.DirEntry, werr error) error {
			if werr != nil {
				return werr
			}
			if p == outPath || (d.IsDir() && d.Name() == TrashDirName) {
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
				return aw.dir(name, info)
			}
			if !d.Type().IsRegular() {
				return nil // links are skipped
			}
			in, err := os.Open(p)
			if err != nil {
				return err
			}
			defer in.Close()
			w, err := aw.file(name, info)
			if err != nil {
				return err
			}
			// TAR headers carry the size: copy exactly that many bytes even if the file grows.
			return copyBlocks(w, io.LimitReader(in, info.Size()), pr)
		})
		if err != nil {
			return err
		}
	}
	if err = aw.close(); err != nil {
		return err
	}
	return f.Close()
}

// ArchiveEntry is one file or folder inside an archive (docs/API.md "Archive contents").
type ArchiveEntry struct {
	Path       string `json:"path"`
	Type       string `json:"type"` // file | folder
	Size       int64  `json:"size"`
	ModifiedAt string `json:"modifiedAt,omitempty"`
}

// ArchiveListing is the contents of an archive without extracting it.
type ArchiveListing struct {
	Format    string         `json:"format"`
	Entries   []ArchiveEntry `json:"entries"`
	Files     int            `json:"files"`
	Folders   int            `json:"folders"`
	Size      int64          `json:"size"`
	Truncated bool           `json:"truncated"`
}

// ListArchive reads the names in archive (no data is written); at most limit entries are returned.
// Links and special entries are skipped; unsafe names make the archive invalid, as for Extract.
func ListArchive(archive string, limit int) (ArchiveListing, error) {
	kind := ArchiveKind(filepath.Base(archive))
	out := ArchiveListing{Format: kind, Entries: []ArchiveEntry{}}
	add := func(name string, dir bool, size int64, mod time.Time) error {
		clean, err := safeName(name)
		if err != nil {
			return err
		}
		if clean == "" {
			return nil
		}
		if len(out.Entries) >= limit {
			out.Truncated = true
			return errStop
		}
		e := ArchiveEntry{Path: clean, Type: "file", Size: size}
		if dir {
			e.Type, e.Size = "folder", 0
			out.Folders++
		} else {
			out.Files++
			out.Size += size
		}
		if !mod.IsZero() {
			e.ModifiedAt = mod.UTC().Format(time.RFC3339)
		}
		out.Entries = append(out.Entries, e)
		return nil
	}
	finish := func(err error) (ArchiveListing, error) {
		if err == nil || errors.Is(err, errStop) {
			return out, nil
		}
		return ArchiveListing{}, err
	}
	switch kind {
	case "":
		return ArchiveListing{}, ErrUnsupportedArchive
	case "zip":
		zr, err := zip.OpenReader(archive)
		if err != nil {
			return ArchiveListing{}, ErrBadArchive
		}
		defer zr.Close()
		for _, f := range zr.File {
			m := f.Mode()
			if !m.IsDir() && !m.IsRegular() {
				continue
			}
			if err := add(f.Name, m.IsDir(), int64(f.UncompressedSize64), f.Modified); err != nil {
				return finish(err)
			}
		}
		return out, nil
	}
	f, err := os.Open(archive)
	if err != nil {
		return ArchiveListing{}, err
	}
	defer f.Close()
	var r io.Reader = f
	if kind == "tgz" || kind == "gz" {
		gz, err := gzip.NewReader(f)
		if err != nil {
			return ArchiveListing{}, ErrBadArchive
		}
		defer gz.Close()
		r = gz
	}
	if kind == "gz" { // one compressed file; gzip stores its size (mod 4 GiB) in the last 4 bytes
		info, _ := f.Stat()
		var mod time.Time
		size := int64(-1)
		if info != nil {
			mod = info.ModTime()
			var b [4]byte
			if info.Size() >= 18 {
				if _, err := f.ReadAt(b[:], info.Size()-4); err == nil {
					size = int64(b[0]) | int64(b[1])<<8 | int64(b[2])<<16 | int64(b[3])<<24
				}
			}
		}
		return finish(add(strings.TrimSuffix(filepath.Base(archive), filepath.Ext(archive)), false, size, mod))
	}
	tr := tar.NewReader(r)
	for {
		h, err := tr.Next()
		if err == io.EOF {
			return out, nil
		}
		if err != nil {
			return ArchiveListing{}, ErrBadArchive
		}
		switch h.Typeflag {
		case tar.TypeDir:
			err = add(h.Name, true, 0, h.ModTime)
		case tar.TypeReg, tar.TypeRegA:
			err = add(h.Name, false, h.Size, h.ModTime)
		default:
			continue
		}
		if err != nil {
			return finish(err)
		}
	}
}

var errStop = errors.New("stop")

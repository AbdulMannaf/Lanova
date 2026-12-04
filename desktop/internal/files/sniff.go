package files

import (
	"bytes"
	"io"
	"os"
	"strings"
	"unicode/utf8"
)

// Content-based file type detection for GET /files/{id}/type (docs/API.md).
// The type comes from the first bytes of the file, never from its extension;
// the extension is only compared with it. Keep this table identical to the
// Android host (android/.../files/FileSniffer.kt).

// SniffBytes is how much of a file is read for detection.
const SniffBytes = 4096

// MaxEditBytes is the largest file the web editor may load and save.
const MaxEditBytes = 5 << 20

type signature struct {
	mime string
	exts []string // first = suggested extension
	test func(b []byte) bool
}

func prefix(p string) func([]byte) bool {
	return func(b []byte) bool { return bytes.HasPrefix(b, []byte(p)) }
}

func at(off int, p string) func([]byte) bool {
	return func(b []byte) bool { return len(b) >= off+len(p) && string(b[off:off+len(p)]) == p }
}

func riff(kind string) func([]byte) bool {
	return func(b []byte) bool { return bytes.HasPrefix(b, []byte("RIFF")) && at(8, kind)(b) }
}

// ftyp: ISO base media (MP4, MOV, HEIC, AVIF, 3GP, M4A); the brand is at offset 8.
func ftyp(match func(brand string) bool) func([]byte) bool {
	return func(b []byte) bool { return at(4, "ftyp")(b) && len(b) >= 12 && match(string(b[8:12])) }
}

var signatures = []signature{
	{"image/png", []string{"png"}, prefix("\x89PNG\r\n\x1a\n")},
	{"image/jpeg", []string{"jpg", "jpeg", "jpe", "jfif"}, prefix("\xff\xd8\xff")},
	{"image/gif", []string{"gif"}, func(b []byte) bool { return prefix("GIF87a")(b) || prefix("GIF89a")(b) }},
	{"image/webp", []string{"webp"}, riff("WEBP")},
	{"image/bmp", []string{"bmp"}, prefix("BM")},
	{"image/x-icon", []string{"ico", "cur"}, prefix("\x00\x00\x01\x00")},
	{"image/tiff", []string{"tif", "tiff", "dng", "cr2", "nef", "arw"}, func(b []byte) bool { return prefix("II*\x00")(b) || prefix("MM\x00*")(b) }},
	{"image/vnd.adobe.photoshop", []string{"psd"}, prefix("8BPS")},
	{"image/heic", []string{"heic", "heif"}, ftyp(func(s string) bool { return s == "heic" || s == "heix" || s == "mif1" || s == "msf1" || s == "hevc" })},
	{"image/avif", []string{"avif"}, ftyp(func(s string) bool { return s == "avif" || s == "avis" })},
	{"video/quicktime", []string{"mov", "qt"}, ftyp(func(s string) bool { return s == "qt  " })},
	{"audio/mp4", []string{"m4a", "m4b"}, ftyp(func(s string) bool { return s == "M4A " || s == "M4B " })},
	{"video/3gpp", []string{"3gp", "3g2"}, ftyp(func(s string) bool { return strings.HasPrefix(s, "3g") })},
	{"video/mp4", []string{"mp4", "m4v"}, ftyp(func(string) bool { return true })},
	{"application/pdf", []string{"pdf"}, prefix("%PDF-")},
	{"application/zip", []string{"zip", "docx", "xlsx", "pptx", "odt", "ods", "odp", "epub", "jar", "apk", "aar", "xpi", "vsix", "kmz", "3mf"}, func(b []byte) bool {
		return prefix("PK\x03\x04")(b) || prefix("PK\x05\x06")(b)
	}},
	{"application/gzip", []string{"gz", "tgz"}, prefix("\x1f\x8b")},
	{"application/x-7z-compressed", []string{"7z"}, prefix("7z\xbc\xaf\x27\x1c")},
	{"application/vnd.rar", []string{"rar"}, prefix("Rar!\x1a\x07")},
	{"application/x-tar", []string{"tar"}, at(257, "ustar")},
	{"application/x-bzip2", []string{"bz2", "tbz2"}, prefix("BZh")},
	{"application/x-xz", []string{"xz", "txz"}, prefix("\xfd7zXZ\x00")},
	{"audio/flac", []string{"flac"}, prefix("fLaC")},
	{"audio/ogg", []string{"ogg", "oga", "ogv", "opus"}, prefix("OggS")},
	{"audio/wav", []string{"wav"}, riff("WAVE")},
	{"video/x-msvideo", []string{"avi"}, riff("AVI ")},
	{"video/x-matroska", []string{"mkv", "webm", "mka"}, prefix("\x1a\x45\xdf\xa3")},
	{"audio/mpeg", []string{"mp3"}, func(b []byte) bool {
		return prefix("ID3")(b) || (len(b) > 1 && b[0] == 0xff && b[1]&0xe0 == 0xe0 && b[1]&0x06 != 0)
	}},
	{"application/vnd.sqlite3", []string{"db", "sqlite", "sqlite3"}, prefix("SQLite format 3\x00")},
	{"application/x-elf", []string{"so", "bin", "elf", "o"}, prefix("\x7fELF")},
	{"application/vnd.microsoft.portable-executable", []string{"exe", "dll", "sys", "scr", "msi", "efi"}, prefix("MZ")},
	{"application/java-vm", []string{"class"}, prefix("\xca\xfe\xba\xbe")},
	{"application/wasm", []string{"wasm"}, prefix("\x00asm")},
	{"font/woff", []string{"woff"}, prefix("wOFF")},
	{"font/woff2", []string{"woff2"}, prefix("wOF2")},
	{"font/ttf", []string{"ttf"}, prefix("\x00\x01\x00\x00")},
	{"font/otf", []string{"otf"}, prefix("OTTO")},
}

// binaryExts are extensions of the binary formats above: a text file named
// like this is mislabelled.
var binaryExts = func() map[string]bool {
	m := map[string]bool{}
	for _, s := range signatures {
		for _, e := range s.exts {
			m[e] = true
		}
	}
	// Generic names used for both text and binary data are never a mismatch.
	for _, e := range []string{"bin", "o", "db"} {
		delete(m, e)
	}
	return m
}()

// TypeInfo is the response of GET /files/{id}/type.
type TypeInfo struct {
	MimeType          string  `json:"mimeType"`
	DetectedExtension *string `json:"detectedExtension"`
	ExtensionMatches  bool    `json:"extensionMatches"`
	Editable          bool    `json:"editable"`
	Text              bool    `json:"text"`
}

// isText reports valid UTF-8 (BOM allowed) without NUL bytes, or UTF-16 with a BOM.
// A multi-byte character cut off at the end of the sample is not an error.
func isText(b []byte) bool {
	if bytes.HasPrefix(b, []byte("\xff\xfe")) || bytes.HasPrefix(b, []byte("\xfe\xff")) {
		return true
	}
	b = bytes.TrimPrefix(b, []byte("\xef\xbb\xbf"))
	if bytes.IndexByte(b, 0) >= 0 {
		return false
	}
	for i := 0; i < len(b); {
		r, n := utf8.DecodeRune(b[i:])
		if r == utf8.RuneError && n <= 1 {
			return len(b)-i < utf8.UTFMax && !utf8.FullRune(b[i:])
		}
		i += n
	}
	return true
}

// Detect classifies content (the first SniffBytes of a file) and compares it with ext
// (lowercase, without the dot; "" = no extension).
func Detect(head []byte, ext string) TypeInfo {
	ext = strings.ToLower(ext)
	suggest := func(e string) *string { return &e }
	// UTF-16 text with a byte-order mark first: FF FE would otherwise look like an MP3 frame.
	utf16 := bytes.HasPrefix(head, []byte{0xff, 0xfe}) || bytes.HasPrefix(head, []byte{0xfe, 0xff})
	for _, s := range signatures {
		if utf16 {
			break
		}
		if !s.test(head) {
			continue
		}
		ti := TypeInfo{MimeType: s.mime, ExtensionMatches: false}
		for _, e := range s.exts {
			if e == ext {
				ti.ExtensionMatches = true
			}
		}
		if !ti.ExtensionMatches {
			ti.DetectedExtension = suggest(s.exts[0])
		}
		return ti
	}
	if isText(head) {
		ti := TypeInfo{MimeType: "text/plain", Text: true, ExtensionMatches: !binaryExts[ext]}
		lower := strings.ToLower(string(head[:min(len(head), 512)]))
		trimmed := strings.TrimSpace(strings.TrimPrefix(lower, "\ufeff"))
		detected := "txt"
		switch {
		case strings.Contains(lower, "<svg"):
			ti.MimeType, detected = "image/svg+xml", "svg"
		case strings.HasPrefix(trimmed, "<!doctype html") || strings.HasPrefix(trimmed, "<html"):
			ti.MimeType, detected = "text/html", "html"
		}
		if !ti.ExtensionMatches {
			ti.DetectedExtension = suggest(detected)
		}
		return ti
	}
	// Unknown binary data: nothing to compare the extension with.
	return TypeInfo{MimeType: "application/octet-stream", ExtensionMatches: true}
}

// DetectFile reads the start of path and detects its type.
func DetectFile(path, ext string) (TypeInfo, error) {
	f, err := os.Open(path)
	if err != nil {
		return TypeInfo{}, err
	}
	defer f.Close()
	head := make([]byte, SniffBytes)
	n, err := io.ReadFull(f, head)
	if err != nil && err != io.ErrUnexpectedEOF && err != io.EOF {
		return TypeInfo{}, err
	}
	return Detect(head[:n], ext), nil
}

package files

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"errors"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

// Shortcut files (docs/API.md "Shortcuts and links"). The parsers work on
// bytes only, on every OS, and never trust offsets or sizes in the file.

// MaxShortcutSize: larger files are not treated as shortcuts.
const MaxShortcutSize = 1 << 20

// ErrNotShortcut: the data is not a usable shortcut of that kind.
var ErrNotShortcut = errors.New("not a shortcut")

// ShortcutKind returns "lnk", "url" or "desktop" for a file name, or "".
func ShortcutKind(name string) string {
	switch strings.ToLower(Extension(name)) {
	case "lnk":
		return "lnk"
	case "url":
		return "url"
	case "desktop":
		return "desktop"
	}
	return ""
}

// ParseShortcut returns the raw target of a shortcut: a path for "lnk", a URL
// for "url" and "desktop".
func ParseShortcut(kind string, data []byte) (string, error) {
	if len(data) > MaxShortcutSize {
		return "", ErrNotShortcut
	}
	switch kind {
	case "lnk":
		return ParseLnk(data)
	case "url":
		return iniValue(data, "internetshortcut", "URL", "")
	case "desktop":
		return iniValue(data, "desktop entry", "URL", "Link")
	}
	return "", ErrNotShortcut
}

// iniValue reads key from [section] (case-insensitive section name). When
// wantType is set, the section must also contain Type=<wantType>.
func iniValue(data []byte, section, key, wantType string) (string, error) {
	data = bytes.TrimPrefix(data, []byte{0xEF, 0xBB, 0xBF})
	if !utf8.Valid(data) {
		data = []byte(latin1(data))
	}
	in, value, typ := false, "", ""
	found := false
	sc := bufio.NewScanner(bytes.NewReader(data))
	sc.Buffer(make([]byte, 0, 64*1024), MaxShortcutSize)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || line[0] == '#' || line[0] == ';' {
			continue
		}
		if line[0] == '[' && strings.HasSuffix(line, "]") {
			if in {
				break // only the first matching section counts
			}
			in = strings.EqualFold(strings.TrimSpace(line[1:len(line)-1]), section)
			continue
		}
		if !in {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		k, v = strings.TrimSpace(k), strings.TrimSpace(v)
		switch k {
		case key:
			if !found {
				value, found = v, true
			}
		case "Type":
			typ = v
		}
	}
	if !found || value == "" || (wantType != "" && typ != wantType) {
		return "", ErrNotShortcut
	}
	return value, nil
}

// Shell link flags (MS-SHLLINK 2.1.1).
const (
	lnkHasIDList       = 1 << 0
	lnkHasLinkInfo     = 1 << 1
	lnkHasName         = 1 << 2
	lnkHasRelativePath = 1 << 3
	lnkIsUnicode       = 1 << 7
	lnkForceNoLinkInfo = 1 << 8

	lnkInfoVolumeIDAndLocalBasePath = 1 << 0
)

var lnkCLSID = []byte{0x01, 0x14, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46}

// ParseLnk returns the target of a Windows shell link (MS-SHLLINK): the
// LinkInfo LocalBasePath + CommonPathSuffix, otherwise the RELATIVE_PATH
// string (relative to the link's folder; the caller resolves it).
func ParseLnk(b []byte) (string, error) {
	local, rel, err := ParseLnkTargets(b)
	if local != "" {
		return local, err
	}
	return rel, err
}

// ParseLnkTargets returns both the LinkInfo local path and the RELATIVE_PATH
// string ("" when absent); at least one is set when err is nil.
func ParseLnkTargets(b []byte) (local, rel string, err error) {
	if len(b) < 0x4C || len(b) > MaxShortcutSize || binary.LittleEndian.Uint32(b) != 0x4C || !bytes.Equal(b[4:20], lnkCLSID) {
		return "", "", ErrNotShortcut
	}
	flags := binary.LittleEndian.Uint32(b[20:])
	off := 0x4C
	if flags&lnkHasIDList != 0 {
		if off+2 > len(b) {
			return "", "", ErrNotShortcut
		}
		off += 2 + int(binary.LittleEndian.Uint16(b[off:]))
	}
	if flags&lnkHasLinkInfo != 0 {
		if off+4 > len(b) {
			return "", "", ErrNotShortcut
		}
		size := int(binary.LittleEndian.Uint32(b[off:]))
		if size < 0x1C || size > len(b)-off {
			return "", "", ErrNotShortcut
		}
		if flags&lnkForceNoLinkInfo == 0 {
			local = linkInfoPath(b[off : off+size])
		}
		off += size
	}
	if flags&lnkHasRelativePath == 0 {
		if local == "" {
			return "", "", ErrNotShortcut
		}
		return local, "", nil
	}
	unicode := flags&lnkIsUnicode != 0
	if flags&lnkHasName != 0 {
		var ok bool
		if _, off, ok = countedString(b, off, unicode); !ok {
			return local, "", errIf(local)
		}
	}
	rel, _, ok := countedString(b, off, unicode)
	if !ok || rel == "" {
		return local, "", errIf(local)
	}
	return local, rel, nil
}

// errIf: a broken RELATIVE_PATH only matters when there is no local path.
func errIf(local string) error {
	if local == "" {
		return ErrNotShortcut
	}
	return nil
}

// linkInfoPath reads LocalBasePath (+ CommonPathSuffix) from a LinkInfo structure.
func linkInfoPath(li []byte) string {
	u32 := func(o int) int { return int(binary.LittleEndian.Uint32(li[o:])) }
	header := u32(4)
	if header < 0x1C || header > len(li) || u32(8)&lnkInfoVolumeIDAndLocalBasePath == 0 {
		return ""
	}
	var base, suffix string
	var ok bool
	if header >= 0x24 && len(li) >= 0x24 {
		base, ok = utf16z(li, u32(0x1C))
		if ok {
			suffix, _ = utf16z(li, u32(0x20))
		}
	}
	if !ok || base == "" {
		base, ok = ansiz(li, u32(0x10))
		if !ok {
			return ""
		}
		suffix, _ = ansiz(li, u32(0x18))
	}
	if base == "" {
		return ""
	}
	if suffix != "" && !strings.HasSuffix(base, `\`) {
		base += `\`
	}
	return base + suffix
}

// ansiz reads a NUL-terminated code-page string at o (UTF-8 if valid, else Latin-1).
func ansiz(b []byte, o int) (string, bool) {
	if o <= 0 || o >= len(b) {
		return "", false
	}
	end := bytes.IndexByte(b[o:], 0)
	if end < 0 {
		return "", false
	}
	s := b[o : o+end]
	if utf8.Valid(s) {
		return string(s), true
	}
	return latin1(s), true
}

// utf16z reads a NUL-terminated UTF-16LE string at o.
func utf16z(b []byte, o int) (string, bool) {
	if o <= 0 || o >= len(b) {
		return "", false
	}
	var u []uint16
	for i := o; i+1 < len(b); i += 2 {
		c := binary.LittleEndian.Uint16(b[i:])
		if c == 0 {
			return string(utf16.Decode(u)), true
		}
		u = append(u, c)
	}
	return "", false
}

// countedString reads a StringData entry (MS-SHLLINK 2.4) at off.
func countedString(b []byte, off int, unicode bool) (string, int, bool) {
	if off < 0 || off+2 > len(b) {
		return "", off, false
	}
	n := int(binary.LittleEndian.Uint16(b[off:]))
	off += 2
	if !unicode {
		if off+n > len(b) {
			return "", off, false
		}
		return latin1(b[off : off+n]), off + n, true
	}
	if off+2*n > len(b) {
		return "", off, false
	}
	u := make([]uint16, n)
	for i := range u {
		u[i] = binary.LittleEndian.Uint16(b[off+2*i:])
	}
	return string(utf16.Decode(u)), off + 2*n, true
}

func latin1(b []byte) string {
	r := make([]rune, len(b))
	for i, c := range b {
		r[i] = rune(c)
	}
	return string(r)
}

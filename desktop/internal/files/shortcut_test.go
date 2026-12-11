package files

import (
	"bytes"
	"encoding/binary"
	"testing"
	"unicode/utf16"
)

// BuildLnk builds a minimal shell link. local = LinkInfo LocalBasePath (ANSI,
// and Unicode when unicode is set); rel = RELATIVE_PATH string data.
func buildLnk(local, suffix, rel string, unicode bool) []byte {
	var b bytes.Buffer
	flags := uint32(0)
	if local != "" {
		flags |= lnkHasLinkInfo
	}
	if rel != "" {
		flags |= lnkHasRelativePath
	}
	if unicode {
		flags |= lnkIsUnicode
	}
	flags |= lnkHasIDList
	hdr := make([]byte, 0x4C)
	binary.LittleEndian.PutUint32(hdr, 0x4C)
	copy(hdr[4:], lnkCLSID)
	binary.LittleEndian.PutUint32(hdr[20:], flags)
	b.Write(hdr)
	// IDList: 4 bytes of opaque data.
	b.Write([]byte{4, 0, 0xAA, 0xBB, 0xCC, 0xDD})
	if local != "" {
		hsize := 0x1C
		if unicode {
			hsize = 0x24
		}
		body := []byte{}
		baseOff := hsize
		body = append(body, append([]byte(local), 0)...)
		sufOff := hsize + len(body)
		body = append(body, append([]byte(suffix), 0)...)
		var ubase, usuf int
		if unicode {
			ubase = hsize + len(body)
			body = append(body, u16z(local)...)
			usuf = hsize + len(body)
			body = append(body, u16z(suffix)...)
		}
		li := make([]byte, hsize)
		binary.LittleEndian.PutUint32(li[0:], uint32(hsize+len(body)))
		binary.LittleEndian.PutUint32(li[4:], uint32(hsize))
		binary.LittleEndian.PutUint32(li[8:], lnkInfoVolumeIDAndLocalBasePath)
		binary.LittleEndian.PutUint32(li[0x10:], uint32(baseOff))
		binary.LittleEndian.PutUint32(li[0x18:], uint32(sufOff))
		if unicode {
			binary.LittleEndian.PutUint32(li[0x1C:], uint32(ubase))
			binary.LittleEndian.PutUint32(li[0x20:], uint32(usuf))
		}
		b.Write(li)
		b.Write(body)
	}
	if rel != "" {
		if unicode {
			u := utf16.Encode([]rune(rel))
			binary.Write(&b, binary.LittleEndian, uint16(len(u)))
			binary.Write(&b, binary.LittleEndian, u)
		} else {
			binary.Write(&b, binary.LittleEndian, uint16(len(rel)))
			b.WriteString(rel)
		}
	}
	return b.Bytes()
}

func u16z(s string) []byte {
	var b bytes.Buffer
	binary.Write(&b, binary.LittleEndian, utf16.Encode([]rune(s)))
	b.Write([]byte{0, 0})
	return b.Bytes()
}

func TestParseLnk(t *testing.T) {
	good := buildLnk(`C:\Users\me\Docs`, `report.txt`, "", true)
	tests := []struct {
		name string
		data []byte
		want string
		ok   bool
	}{
		{"unicode local + suffix", good, `C:\Users\me\Docs\report.txt`, true},
		{"ansi local", buildLnk(`D:\data\a.txt`, "", "", false), `D:\data\a.txt`, true},
		{"relative only", buildLnk("", "", `..\docs\a.txt`, true), `..\docs\a.txt`, true},
		{"relative ansi", buildLnk("", "", `a.txt`, false), `a.txt`, true},
		{"local wins over relative", buildLnk(`E:\x`, "", `y`, true), `E:\x`, true},
		{"empty", nil, "", false},
		{"garbage", bytes.Repeat([]byte{0xFF}, 200), "", false},
		{"wrong clsid", append(append([]byte{0x4C, 0, 0, 0}, make([]byte, 16)...), make([]byte, 60)...), "", false},
		{"header only", good[:0x4C], "", false},
		{"truncated idlist", good[:0x4D], "", false},
		{"truncated linkinfo", good[:0x4C+6+10], "", false},
		{"truncated strings", buildLnk("", "", `abcdef`, true)[:0x4C+6+5], "", false},
		{"no target", buildLnk("", "", "", true), "", false},
	}
	for i := 0x4C; i < len(good); i++ { // every truncation fails cleanly, never panics
		ParseLnk(good[:i])
	}
	for _, tc := range tests {
		got, err := ParseLnk(tc.data)
		if (err == nil) != tc.ok || got != tc.want {
			t.Errorf("%s: got %q, %v", tc.name, got, err)
		}
	}
	// Offsets pointing past the structure are refused, not followed.
	bad := append([]byte(nil), good...)
	binary.LittleEndian.PutUint32(bad[0x4C+6+0x1C:], 0xFFFFFF)
	binary.LittleEndian.PutUint32(bad[0x4C+6+0x10:], 0xFFFFFF)
	if _, err := ParseLnk(bad); err == nil {
		t.Error("out-of-range offsets accepted")
	}
	if _, err := ParseShortcut("lnk", make([]byte, MaxShortcutSize+1)); err == nil {
		t.Error("oversized file accepted")
	}
}

func TestParseURLAndDesktop(t *testing.T) {
	tests := []struct {
		kind, data, want string
		ok               bool
	}{
		{"url", "[InternetShortcut]\r\nURL=https://example.com/a\r\nIconIndex=0\r\n", "https://example.com/a", true},
		{"url", "\xEF\xBB\xBF[internetshortcut]\nURL = file:///C:/x.txt\n", "file:///C:/x.txt", true},
		{"url", "[Other]\nURL=https://x\n", "", false},
		{"url", "[InternetShortcut]\nIconFile=x\n", "", false},
		{"desktop", "[Desktop Entry]\nType=Link\nName=Docs\nURL=file:///home/me/docs\n", "file:///home/me/docs", true},
		{"desktop", "# c\n[Desktop Entry]\nURL=https://example.com\nType=Link\n[Desktop Action x]\nURL=https://evil\n", "https://example.com", true},
		{"desktop", "[Desktop Entry]\nType=Application\nExec=rm -rf /\nURL=https://x\n", "", false},
		{"desktop", "[Desktop Action x]\nType=Link\nURL=https://x\n", "", false},
		{"desktop", "garbage\x00\xff", "", false},
	}
	for i, tc := range tests {
		got, err := ParseShortcut(tc.kind, []byte(tc.data))
		if (err == nil) != tc.ok || got != tc.want {
			t.Errorf("%d %s: got %q, %v", i, tc.kind, got, err)
		}
	}
}

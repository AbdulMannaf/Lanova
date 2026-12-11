package api_test

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"lanova/desktop/internal/fsx"
)

// lnkBytes builds a shell link with an ANSI LinkInfo LocalBasePath (local) or
// only an ANSI RELATIVE_PATH (rel).
func lnkBytes(local, rel string) []byte {
	var b bytes.Buffer
	hdr := make([]byte, 0x4C)
	binary.LittleEndian.PutUint32(hdr, 0x4C)
	copy(hdr[4:], []byte{0x01, 0x14, 0x02, 0, 0, 0, 0, 0, 0xC0, 0, 0, 0, 0, 0, 0, 0x46})
	flags := uint32(0)
	if local != "" {
		flags |= 0x2
	}
	if rel != "" {
		flags |= 0x8
	}
	binary.LittleEndian.PutUint32(hdr[20:], flags)
	b.Write(hdr)
	if local != "" {
		li := make([]byte, 0x1C)
		body := append([]byte(local), 0, 0) // base + empty suffix
		binary.LittleEndian.PutUint32(li[0:], uint32(0x1C+len(body)))
		binary.LittleEndian.PutUint32(li[4:], 0x1C)
		binary.LittleEndian.PutUint32(li[8:], 1)
		binary.LittleEndian.PutUint32(li[0x10:], 0x1C)
		binary.LittleEndian.PutUint32(li[0x18:], uint32(0x1C+len(local)+1))
		b.Write(li)
		b.Write(body)
	}
	if rel != "" {
		binary.Write(&b, binary.LittleEndian, uint16(len(rel)))
		b.WriteString(rel)
	}
	return b.Bytes()
}

func fileURL(p string) string {
	p = filepath.ToSlash(p)
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	return (&url.URL{Scheme: "file", Path: p}).String()
}

func TestLinkTarget(t *testing.T) {
	e := newEnv(t)
	alice := e.login("alice", "pw-alice")
	docs := filepath.Join(e.root, "docs")
	inside := filepath.Join(docs, "a.txt")
	secret := filepath.Join(e.other, "secret.txt")
	write := func(name, data string) string {
		p := filepath.Join(e.root, name)
		if err := os.WriteFile(p, []byte(data), 0o644); err != nil {
			t.Fatal(err)
		}
		return p
	}
	cases := []struct {
		name, path   string
		status       int
		code, kind   string
		target, link string
	}{
		{"lnk relative", write("rel.lnk", string(lnkBytes("", `docs\a.txt`))), 200, "", "lnk", inside, ""},
		{"lnk traversal", write("trav.lnk", string(lnkBytes("", `..\private\secret.txt`))), 403, "outside", "", "", ""},
		{"lnk missing inside", write("miss.lnk", string(lnkBytes("", `docs\nope.txt`))), 404, "target_missing", "", "", ""},
		{"lnk missing outside", write("missout.lnk", string(lnkBytes("", `..\private\nope.txt`))), 403, "outside", "", "", ""},
		{"lnk garbage", write("bad.lnk", "not a shell link at all"), 404, "not_link", "", "", ""},
		{"lnk truncated", write("trunc.lnk", string(lnkBytes("", `docs\a.txt`)[:0x50])), 404, "not_link", "", "", ""},
		{"url https", write("site.url", "[InternetShortcut]\r\nURL=https://example.com/x\r\n"), 200, "", "url", "", "https://example.com/x"},
		{"url file inside", write("in.url", "[InternetShortcut]\nURL="+fileURL(inside)+"\n"), 200, "", "url", inside, ""},
		{"url file outside", write("out.url", "[InternetShortcut]\nURL="+fileURL(secret)+"\n"), 403, "outside", "", "", ""},
		{"url file traversal", write("trav.url", "[InternetShortcut]\nURL="+fileURL(docs)+"/../../private/secret.txt\n"), 403, "outside", "", "", ""},
		{"url other scheme", write("mail.url", "[InternetShortcut]\nURL=javascript:alert(1)\n"), 400, "unsupported", "", "", ""},
		{"desktop link", write("docs.desktop", "[Desktop Entry]\nType=Link\nURL="+fileURL(docs)+"\n"), 200, "", "desktop", docs, ""},
		{"desktop relative", write("rel.desktop", "[Desktop Entry]\nType=Link\nURL=docs/a.txt\n"), 200, "", "desktop", inside, ""},
		{"desktop app", write("app.desktop", "[Desktop Entry]\nType=Application\nExec=x\nURL=https://x\n"), 404, "not_link", "", "", ""},
		{"plain file", inside, 404, "not_link", "", "", ""},
		{"lnk outside local, relative ok", write("fb1.lnk", string(lnkBytes(secret, `docs\a.txt`))), 200, "", "lnk", inside, ""},
		{"lnk missing local, relative ok", write("fb2.lnk", string(lnkBytes(filepath.Join(docs, "gone.txt"), `docs\a.txt`))), 200, "", "lnk", inside, ""},
		{"lnk foreign drive, relative ok", write("fb3.lnk", string(lnkBytes(`Q:\Users\x\a.txt`, `docs\a.txt`))), 200, "", "lnk", inside, ""},
		{"lnk outside local, relative outside", write("fb4.lnk", string(lnkBytes(secret, `..\private\secret.txt`))), 403, "outside", "", "", ""},
		{"lnk missing local, relative missing", write("fb5.lnk", string(lnkBytes(filepath.Join(docs, "gone.txt"), `docs\nope.txt`))), 404, "target_missing", "", "", ""},
	}
	if runtime.GOOS == "windows" {
		cases = append(cases,
			struct {
				name, path   string
				status       int
				code, kind   string
				target, link string
			}{"lnk local inside", write("loc.lnk", string(lnkBytes(inside, ""))), 200, "", "lnk", inside, ""},
			struct {
				name, path   string
				status       int
				code, kind   string
				target, link string
			}{"lnk local outside", write("locout.lnk", string(lnkBytes(secret, ""))), 403, "outside", "", "", ""},
		)
	}
	big := write("big.url", "[InternetShortcut]\nURL=https://example.com\n"+strings.Repeat("x", 1<<20))
	cases = append(cases, struct {
		name, path   string
		status       int
		code, kind   string
		target, link string
	}{"too large", big, 404, "not_link", "", "", ""})

	for _, tc := range cases {
		res := alice.do("GET", "/api/files/"+fsx.EncodeID(tc.path)+"/link-target", nil)
		if res.Code != tc.status {
			t.Errorf("%s: status %d %s", tc.name, res.Code, res.Body)
			continue
		}
		var body struct {
			Kind   string
			Code   string
			URL    *string
			Target *struct{ ID, Name string }
		}
		json.Unmarshal(res.Body.Bytes(), &body)
		if tc.status != 200 {
			if body.Code != tc.code {
				t.Errorf("%s: code %q", tc.name, body.Code)
			}
			if strings.Contains(res.Body.String(), "private") || strings.Contains(res.Body.String(), "secret") {
				t.Errorf("%s: response reveals the target: %s", tc.name, res.Body)
			}
			continue
		}
		if body.Kind != tc.kind {
			t.Errorf("%s: kind %q", tc.name, body.Kind)
		}
		if tc.link != "" && (body.URL == nil || *body.URL != tc.link || body.Target != nil) {
			t.Errorf("%s: url %s", tc.name, res.Body)
		}
		if tc.target != "" && (body.Target == nil || body.Target.ID != fsx.EncodeID(tc.target) || body.URL != nil) {
			t.Errorf("%s: target %s", tc.name, res.Body)
		}
	}

	// A shortcut outside the user's locations cannot be read at all.
	os.WriteFile(filepath.Join(e.other, "x.url"), []byte("[InternetShortcut]\nURL=https://example.com\n"), 0o644)
	if res := alice.do("GET", "/api/files/"+fsx.EncodeID(filepath.Join(e.other, "x.url"))+"/link-target", nil); res.Code != 403 {
		t.Errorf("shortcut outside scope: %d", res.Code)
	}
	if res := alice.do("GET", "/api/files/"+fsx.EncodeID(filepath.Join(e.root, "..", "private", "x.url"))+"/link-target", nil); res.Code == 200 {
		t.Errorf("unclean id accepted: %s", res.Body)
	}
}

func TestLinkTargetSymlinks(t *testing.T) {
	e := newEnv(t)
	alice := e.login("alice", "pw-alice")
	in := filepath.Join(e.root, "in-link")
	if err := os.Symlink(filepath.Join(e.root, "docs", "a.txt"), in); err != nil {
		t.Skip("symbolic links not available:", err)
	}
	out := filepath.Join(e.root, "out-link")
	os.Symlink(filepath.Join(e.other, "secret.txt"), out)
	chain := filepath.Join(e.root, "chain-link") // inside link -> outside link
	os.Symlink(out, chain)
	dangling := filepath.Join(e.root, "dangling")
	os.Symlink(filepath.Join(e.root, "docs", "gone.txt"), dangling)

	for _, tc := range []struct {
		path   string
		status int
		code   string
	}{
		{in, 200, ""},
		{out, 403, "outside"},
		{chain, 403, "outside"},
		{dangling, 404, "target_missing"},
	} {
		res := alice.do("GET", "/api/files/"+fsx.EncodeID(tc.path)+"/link-target", nil)
		if res.Code != tc.status || (tc.code != "" && !strings.Contains(res.Body.String(), `"`+tc.code+`"`)) {
			t.Errorf("%s: %d %s", filepath.Base(tc.path), res.Code, res.Body)
		}
		if tc.status == 200 && !strings.Contains(res.Body.String(), `"kind":"symlink"`) {
			t.Errorf("%s: %s", filepath.Base(tc.path), res.Body)
		}
	}
}

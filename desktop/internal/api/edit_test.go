package api_test

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"lanova/desktop/internal/files"
	"lanova/desktop/internal/fsx"
)

func TestFileTypeAndSaveContent(t *testing.T) {
	e := newEnv(t)
	c := e.login("alice", "pw-alice")
	txt := filepath.Join(e.root, "docs", "a.txt")
	id := fsx.EncodeID(txt)

	// Type: text, editable for an editor.
	res := c.do("GET", "/api/files/"+id+"/type", nil)
	var ti files.TypeInfo
	json.Unmarshal(res.Body.Bytes(), &ti)
	if res.Code != 200 || !ti.Text || !ti.Editable || !ti.ExtensionMatches {
		t.Fatalf("type: %d %s", res.Code, res.Body.String())
	}
	// A PNG named .txt is reported as a mismatch.
	fake := filepath.Join(e.root, "photo.txt")
	os.WriteFile(fake, []byte("\x89PNG\r\n\x1a\nrest"), 0o644)
	res = c.do("GET", "/api/files/"+fsx.EncodeID(fake)+"/type", nil)
	json.Unmarshal(res.Body.Bytes(), &ti)
	if ti.ExtensionMatches || ti.DetectedExtension == nil || *ti.DetectedExtension != "png" || ti.Editable {
		t.Fatalf("mismatch: %s", res.Body.String())
	}

	// Viewer: not editable, and saving is refused.
	v := e.login("victor", "pw-victor")
	res = v.do("GET", "/api/files/"+id+"/type", nil)
	json.Unmarshal(res.Body.Bytes(), &ti)
	if ti.Editable {
		t.Fatal("viewer may edit")
	}
	if res := v.req("PUT", "/api/files/"+id+"/content", strings.NewReader("x"), "text/plain"); res.Code != 403 {
		t.Fatalf("viewer saved: %d", res.Code)
	}

	// Stale base: 409, file untouched.
	stale := time.Now().Add(-time.Hour).UTC().Format(time.RFC3339)
	r := c.reqH("PUT", "/api/files/"+id+"/content", "new text", map[string]string{"X-Lanova-Base-Modified": stale})
	if r.Code != 409 || !strings.Contains(r.Body.String(), "modified") {
		t.Fatalf("stale save: %d %s", r.Code, r.Body.String())
	}
	if b, _ := os.ReadFile(txt); string(b) != "hello" {
		t.Fatal("stale save wrote the file")
	}

	// Current base: saved, item returned, no temp files left.
	info, _ := os.Stat(txt)
	r = c.reqH("PUT", "/api/files/"+id+"/content", "नमस्ते\nworld", map[string]string{"X-Lanova-Base-Modified": info.ModTime().UTC().Format(time.RFC3339Nano)})
	if r.Code != 200 {
		t.Fatalf("save: %d %s", r.Code, r.Body.String())
	}
	if b, _ := os.ReadFile(txt); string(b) != "नमस्ते\nworld" {
		t.Fatalf("content = %q", b)
	}
	if ents, _ := os.ReadDir(filepath.Dir(txt)); len(ents) != 1 {
		t.Fatalf("leftover files: %d", len(ents))
	}

	// Too large: 413.
	big := bytes.Repeat([]byte("a"), files.MaxEditBytes+1)
	if res := c.req("PUT", "/api/files/"+id+"/content", bytes.NewReader(big), "text/plain"); res.Code != 413 {
		t.Fatalf("too large: %d", res.Code)
	}
	// Outside the user's locations: refused.
	secret := fsx.EncodeID(filepath.Join(e.other, "secret.txt"))
	if res := c.req("PUT", "/api/files/"+secret+"/content", strings.NewReader("x"), "text/plain"); res.Code != 403 {
		t.Fatalf("outside scope: %d", res.Code)
	}
}

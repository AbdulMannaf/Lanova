package api_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"lanova/desktop/internal/files"
	"lanova/desktop/internal/fsx"
)

type uploadSession struct {
	ID       string      `json:"id"`
	Size     int64       `json:"size"`
	Received int64       `json:"received"`
	State    string      `json:"state"`
	Item     *files.Item `json:"item"`
}

func TestChunkedUpload(t *testing.T) {
	e := newEnv(t)
	c := e.login("alice", "pw-alice")
	dir := fsx.EncodeID(e.root)
	data := bytes.Repeat([]byte("0123456789abcdef"), (9<<20)/16) // 9 MiB: two chunks
	os.WriteFile(filepath.Join(e.root, "big.bin"), []byte("existing"), 0o644)

	res := c.do("POST", "/api/uploads", map[string]any{"parentId": dir, "files": []map[string]any{
		{"name": "big.bin", "size": len(data)}, {"name": "sub/empty.txt", "size": 0},
	}})
	if res.Code != 201 {
		t.Fatalf("create: %d %s", res.Code, res.Body.String())
	}
	var created struct {
		ChunkSize int             `json:"chunkSize"`
		Uploads   []uploadSession `json:"uploads"`
	}
	json.Unmarshal(res.Body.Bytes(), &created)
	if created.ChunkSize != 8<<20 || len(created.Uploads) != 2 {
		t.Fatalf("unexpected create response: %s", res.Body.String())
	}
	up := created.Uploads[0]

	// Staged data is invisible to listings, and an unfinished upload cannot complete.
	send := func(off int, chunk []byte) (int, string) {
		r := c.req("PUT", fmt.Sprintf("/api/uploads/%s?offset=%d", up.ID, off), bytes.NewReader(chunk), "application/octet-stream")
		return r.Code, r.Body.String()
	}
	if code, body := send(0, data[:8<<20]); code != 200 {
		t.Fatalf("chunk 1: %d %s", code, body)
	}
	for _, it := range items(t, c.do("GET", "/api/folders/"+dir+"/children?hidden=true", nil)) {
		if strings.HasPrefix(it.Name, files.UploadStagingPrefix) {
			t.Fatal("staging file listed")
		}
	}
	if r := c.do("POST", "/api/uploads/"+up.ID+"/complete", nil); r.Code != 409 {
		t.Fatalf("complete before all data: %d", r.Code)
	}
	if code, body := send(0, data[:10]); code != 409 || !strings.Contains(body, `"received":8388608`) {
		t.Fatalf("wrong offset: %d %s", code, body)
	}
	if code, body := send(8<<20, append(append([]byte{}, data[8<<20:]...), 'x')); code != 400 {
		t.Fatalf("past the end: %d %s", code, body)
	}
	// The rejected chunk wrote up to the declared size; resume from what the host reports.
	var st uploadSession
	json.Unmarshal(c.do("GET", "/api/uploads/"+up.ID, nil).Body.Bytes(), &st)
	if st.Received != int64(len(data)) {
		if code, body := send(int(st.Received), data[st.Received:]); code != 200 {
			t.Fatalf("chunk 2: %d %s", code, body)
		}
	}
	r := c.do("POST", "/api/uploads/"+up.ID+"/complete", nil)
	json.Unmarshal(r.Body.Bytes(), &st)
	if r.Code != 200 || st.State != "done" || st.Item == nil || st.Item.Name != "big (2).bin" {
		t.Fatalf("complete: %d %s", r.Code, r.Body.String())
	}
	got, _ := os.ReadFile(filepath.Join(e.root, "big (2).bin"))
	if !bytes.Equal(got, data) {
		t.Fatal("content differs")
	}
	// Empty file in a new sub-folder.
	r = c.do("POST", "/api/uploads/"+created.Uploads[1].ID+"/complete", nil)
	if r.Code != 200 {
		t.Fatalf("empty: %d %s", r.Code, r.Body.String())
	}
	if fi, err := os.Stat(filepath.Join(e.root, "sub", "empty.txt")); err != nil || fi.Size() != 0 {
		t.Fatal("empty file missing")
	}
	left, _ := filepath.Glob(filepath.Join(e.root, files.UploadStagingPrefix+"*"))
	if len(left) != 0 {
		t.Fatalf("staging left behind: %v", left)
	}

	// Other users cannot see a session; cancel removes staged data.
	res = c.do("POST", "/api/uploads", map[string]any{"parentId": dir, "files": []map[string]any{{"name": "c.bin", "size": 100}}})
	json.Unmarshal(res.Body.Bytes(), &created)
	id := created.Uploads[0].ID
	c.req("PUT", "/api/uploads/"+id+"?offset=0", bytes.NewReader(data[:50]), "application/octet-stream")
	if r := e.login("victor", "pw-victor").do("GET", "/api/uploads/"+id, nil); r.Code != 404 {
		t.Fatalf("other user: %d", r.Code)
	}
	if r := c.do("DELETE", "/api/uploads/"+id, nil); r.Code != 204 {
		t.Fatalf("cancel: %d", r.Code)
	}
	if left, _ := filepath.Glob(filepath.Join(e.root, files.UploadStagingPrefix+"*")); len(left) != 0 {
		t.Fatalf("cancel left staging: %v", left)
	}
}

func TestChunkedUploadChecksSpaceAndNames(t *testing.T) {
	e := newEnv(t)
	c := e.login("alice", "pw-alice")
	dir := fsx.EncodeID(e.root)
	old := files.FreeSpace
	files.FreeSpace = func(string) (uint64, bool) { return 1000, true }
	defer func() { files.FreeSpace = old }()

	res := c.do("POST", "/api/uploads", map[string]any{"parentId": dir, "files": []map[string]any{{"name": "a", "size": 600}, {"name": "b", "size": 600}}})
	if res.Code != 507 || !strings.Contains(res.Body.String(), `"insufficient_storage"`) || !strings.Contains(res.Body.String(), `"availableBytes":1000`) {
		t.Fatalf("space: %d %s", res.Code, res.Body.String())
	}
	// Open sessions reserve their remaining bytes.
	if r := c.do("POST", "/api/uploads", map[string]any{"parentId": dir, "files": []map[string]any{{"name": "a", "size": 600}}}); r.Code != 201 {
		t.Fatalf("first: %d", r.Code)
	}
	if r := c.do("POST", "/api/uploads", map[string]any{"parentId": dir, "files": []map[string]any{{"name": "b", "size": 600}}}); r.Code != 507 {
		t.Fatalf("reserved: %d", r.Code)
	}
	if r := c.do("POST", "/api/uploads", map[string]any{"parentId": dir, "files": []map[string]any{{"name": "../x", "size": 1}}}); r.Code != 400 {
		t.Fatalf("bad name: %d %s", r.Code, r.Body.String())
	}
	if r := e.login("victor", "pw-victor").do("POST", "/api/uploads", map[string]any{"parentId": dir, "files": []map[string]any{{"name": "v", "size": 1}}}); r.Code != 403 {
		t.Fatalf("viewer: %d", r.Code)
	}
}

func TestUploadReplaceAndHash(t *testing.T) {
	e := newEnv(t)
	c := e.login("alice", "pw-alice")
	dir := fsx.EncodeID(e.root)
	os.WriteFile(filepath.Join(e.root, "a.txt"), []byte("old"), 0o644)
	os.MkdirAll(filepath.Join(e.root, "d"), 0o755)

	// Hash of an existing file: SHA-256 of "old".
	res := c.do("GET", "/api/files/"+fsx.EncodeID(filepath.Join(e.root, "a.txt"))+"/hash", nil)
	if res.Code != 200 || !strings.Contains(res.Body.String(), `"sha256":"cba06b5736faf67e54b07b561eae94395e774c517a7d910a54369e1263ccfbd4"`) || !strings.Contains(res.Body.String(), `"size":3`) {
		t.Fatalf("hash: %d %s", res.Code, res.Body.String())
	}
	if r := c.do("GET", "/api/files/"+fsx.EncodeID(filepath.Join(e.root, "d"))+"/hash", nil); r.Code != 400 {
		t.Fatalf("folder hash: %d", r.Code)
	}

	upload := func(name string, replace bool, body string) uploadSession {
		res := c.do("POST", "/api/uploads", map[string]any{"parentId": dir, "files": []map[string]any{{"name": name, "size": len(body), "replace": replace}}})
		var created struct {
			Uploads []uploadSession `json:"uploads"`
		}
		json.Unmarshal(res.Body.Bytes(), &created)
		up := created.Uploads[0]
		c.req("PUT", fmt.Sprintf("/api/uploads/%s?offset=0", up.ID), strings.NewReader(body), "application/octet-stream")
		r := c.do("POST", "/api/uploads/"+up.ID+"/complete", nil)
		var done uploadSession
		json.Unmarshal(r.Body.Bytes(), &done)
		return done
	}
	// replace: the same name, the old file goes to Trash.
	if s := upload("a.txt", true, "new"); s.State != "done" || s.Item.Name != "a.txt" {
		t.Fatalf("replace: %+v", s)
	}
	if b, _ := os.ReadFile(filepath.Join(e.root, "a.txt")); string(b) != "new" {
		t.Fatalf("content after replace: %q", b)
	}
	if r := c.do("GET", "/api/trash", nil); !strings.Contains(r.Body.String(), "a.txt") {
		t.Fatalf("replaced file not in Trash: %s", r.Body.String())
	}
	// Without replace both are kept.
	if s := upload("a.txt", false, "newer"); s.Item == nil || s.Item.Name != "a (2).txt" {
		t.Fatalf("keep both: %+v", s)
	}
}

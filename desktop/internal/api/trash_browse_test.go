package api_test

import (
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"lanova/desktop/internal/fsx"
)

func TestBrowseTrashedFolder(t *testing.T) {
	e := newEnv(t)
	c := e.login("alice", "pw-alice")
	docs := filepath.Join(e.root, "docs")
	os.MkdirAll(filepath.Join(docs, "inner"), 0o755)
	os.WriteFile(filepath.Join(docs, "inner", "note.md"), []byte("# hi"), 0o644)
	os.WriteFile(filepath.Join(docs, ".hidden"), []byte("h"), 0o644)
	if res := c.do("POST", "/api/files/delete", map[string]any{"ids": []string{fsx.EncodeID(docs)}}); res.Code >= 300 {
		t.Fatalf("trash: %d", res.Code)
	}
	var trash []struct{ ID string }
	json.Unmarshal(c.do("GET", "/api/trash", nil).Body.Bytes(), &trash)
	top := trash[0].ID

	type item struct{ ID, Name, Type, ParentID, Location, MimeType string }
	list := func(id string) (out []item) {
		res := c.do("GET", "/api/trash/"+id+"/children", nil)
		if res.Code != 200 {
			t.Fatalf("children %s: %d %s", id, res.Code, res.Body.String())
		}
		json.Unmarshal(res.Body.Bytes(), &out)
		return out
	}
	kids := list(top)
	if len(kids) != 3 || kids[0].Name != "inner" || kids[0].Type != "folder" || kids[0].ParentID != top || kids[0].Location != docs {
		t.Fatalf("top = %+v", kids)
	}
	inner := list(kids[0].ID)
	if len(inner) != 1 || inner[0].Name != "note.md" || inner[0].ParentID != kids[0].ID || inner[0].Location != filepath.Join(docs, "inner") {
		t.Fatalf("inner = %+v", inner)
	}
	res := c.do("GET", "/api/files/"+inner[0].ID+"/content", nil)
	if res.Code != 200 || res.Body.String() != "# hi" || !strings.HasPrefix(res.Header().Get("Content-Type"), "text/") {
		t.Fatalf("content: %d %q %s", res.Code, res.Body.String(), res.Header().Get("Content-Type"))
	}
	if res := c.do("GET", "/api/files/"+inner[0].ID, nil); res.Code != 200 || !strings.Contains(res.Body.String(), `"isTrashed":true`) {
		t.Fatalf("item: %d %s", res.Code, res.Body.String())
	}

	enc := func(rel string) string { return top + "." + base64.RawURLEncoding.EncodeToString([]byte(rel)) }
	for _, bad := range []string{enc("../a.txt"), enc("inner/../../x"), enc("/etc/passwd"), enc(`C:\Windows`), enc(""), top + ".!!garbage!!", enc(`inner\note.md`), enc("inner/new\nline")} {
		if res := c.do("GET", "/api/trash/"+bad+"/children", nil); res.Code != 400 {
			t.Errorf("%s: %d", bad, res.Code)
		}
	}
	if res := c.do("GET", "/api/trash/"+inner[0].ID+"/children", nil); res.Code != 400 {
		t.Fatalf("file children: %d", res.Code)
	}
	if res := c.do("GET", "/api/files/"+kids[0].ID+"/content", nil); res.Code != 400 {
		t.Fatalf("folder content: %d", res.Code)
	}
	// Only the trashed item as a whole can be deleted or restored.
	if res := c.do("POST", "/api/files/delete", map[string]any{"ids": []string{inner[0].ID}}); res.Code != 400 {
		t.Fatalf("delete nested: %d", res.Code)
	}
	v := e.login("victor", "pw-victor")
	if res := v.do("GET", "/api/trash/"+top+"/children", nil); res.Code != 404 {
		t.Fatalf("other user: %d", res.Code)
	}
}

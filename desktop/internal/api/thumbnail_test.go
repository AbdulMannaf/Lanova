package api_test

import (
	"bytes"
	"encoding/json"
	"image"
	"image/jpeg"
	"os"
	"path/filepath"
	"testing"

	"lanova/desktop/internal/fsx"
)

func TestThumbnail(t *testing.T) {
	e := newEnv(t)
	c := e.login("alice", "pw-alice")
	photo := filepath.Join(e.root, "photo.jpg")
	var buf bytes.Buffer
	jpeg.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 2000, 1000)), nil)
	os.WriteFile(photo, buf.Bytes(), 0o644)
	url := "/api/files/" + fsx.EncodeID(photo) + "/thumbnail?size=200"

	res := c.do("GET", url, nil)
	if res.Code != 200 || res.Header().Get("Content-Type") != "image/jpeg" {
		t.Fatalf("thumbnail: %d %s %s", res.Code, res.Header().Get("Content-Type"), res.Body.String())
	}
	cfg, _, err := image.DecodeConfig(res.Body)
	if err != nil || cfg.Width != 200 || cfg.Height != 100 {
		t.Fatalf("size %dx%d %v", cfg.Width, cfg.Height, err)
	}
	if res.Header().Get("Cache-Control") != "private, max-age=300" {
		t.Fatalf("cache-control %q", res.Header().Get("Cache-Control"))
	}
	etag := res.Header().Get("ETag")
	if etag == "" {
		t.Fatal("no ETag")
	}
	if r2 := c.reqH("GET", url, "", map[string]string{"If-None-Match": etag}); r2.Code != 304 {
		t.Fatalf("revalidate: %d", r2.Code)
	}

	// Out-of-range sizes are clamped.
	res = c.do("GET", "/api/files/"+fsx.EncodeID(photo)+"/thumbnail?size=5000", nil)
	if cfg, _, _ := image.DecodeConfig(res.Body); cfg.Width != 1024 {
		t.Fatalf("clamped width %d", cfg.Width)
	}

	// Folders → 400; files without a preview → 404 not_found.
	if res := c.do("GET", "/api/files/"+fsx.EncodeID(filepath.Join(e.root, "docs"))+"/thumbnail", nil); res.Code != 400 {
		t.Fatalf("folder: %d", res.Code)
	}
	res = c.do("GET", "/api/files/"+fsx.EncodeID(filepath.Join(e.root, "docs", "a.txt"))+"/thumbnail", nil)
	var body struct{ Code, Message string }
	json.Unmarshal(res.Body.Bytes(), &body)
	if res.Code != 404 || body.Code != "not_found" {
		t.Fatalf("text: %d %s", res.Code, res.Body.String())
	}

	// Path confinement as for /content.
	secret := filepath.Join(e.other, "pic.jpg")
	os.WriteFile(secret, buf.Bytes(), 0o644)
	if res := c.do("GET", "/api/files/"+fsx.EncodeID(secret)+"/thumbnail", nil); res.Code < 400 {
		t.Fatalf("outside scope: %d", res.Code)
	}

	// Trashed files keep their thumbnails.
	if res := c.do("POST", "/api/files/delete", map[string]any{"ids": []string{fsx.EncodeID(photo)}}); res.Code >= 300 {
		t.Fatalf("trash: %d", res.Code)
	}
	var trash []struct{ ID string }
	json.Unmarshal(c.do("GET", "/api/trash", nil).Body.Bytes(), &trash)
	if len(trash) == 0 {
		t.Fatal("trash empty")
	}
	if res := c.do("GET", "/api/files/"+trash[0].ID+"/thumbnail?size=100", nil); res.Code != 200 {
		t.Fatalf("trashed thumbnail: %d %s", res.Code, res.Body.String())
	}
}

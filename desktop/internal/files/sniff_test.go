package files

import "testing"

func TestDetect(t *testing.T) {
	png := []byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")
	zip := []byte("PK\x03\x04\x14\x00\x06\x00")
	mp4 := []byte("\x00\x00\x00\x18ftypisom\x00\x00\x02\x00")
	heic := []byte("\x00\x00\x00\x18ftypheic\x00\x00\x00\x00")
	cases := []struct {
		name    string
		head    []byte
		ext     string
		mime    string
		matches bool
		suggest string
		text    bool
	}{
		{"png ok", png, "png", "image/png", true, "", false},
		{"png named txt", png, "txt", "image/png", false, "png", false},
		{"png upper ext", png, "PNG", "image/png", true, "", false},
		{"docx is zip", zip, "docx", "application/zip", true, "", false},
		{"zip named jpg", zip, "jpg", "application/zip", false, "zip", false},
		{"mp4", mp4, "mp4", "video/mp4", true, "", false},
		{"heic not mp4", heic, "mp4", "image/heic", false, "heic", false},
		{"text named png", []byte("hello world\n"), "png", "text/plain", false, "txt", true},
		{"text as go", []byte("package main\n"), "go", "text/plain", true, "", true},
		{"text no ext", []byte("readme"), "", "text/plain", true, "", true},
		{"utf8 hindi", []byte("नमस्ते"), "txt", "text/plain", true, "", true},
		{"svg as png", []byte("<?xml version=\"1.0\"?><svg xmlns=\"http://www.w3.org/2000/svg\"/>"), "png", "image/svg+xml", false, "svg", true},
		{"html", []byte("<!DOCTYPE html><html>"), "html", "text/html", true, "", true},
		{"text bin ok", []byte("data"), "bin", "text/plain", true, "", true},
		{"unknown binary", []byte{0x00, 0x13, 0x37, 0x00, 0xff}, "dat", "application/octet-stream", true, "", false},
		{"utf16le bom text", []byte{0xff, 0xfe, 0x68, 0x00, 0x69, 0x00}, "txt", "text/plain", true, "", true},
		{"utf16be bom text", []byte{0xfe, 0xff, 0x00, 0x68, 0x00, 0x69}, "txt", "text/plain", true, "", true},
		{"cut utf8 at end", append([]byte("abc"), 0xe0, 0xa4), "txt", "text/plain", true, "", true},
	}
	for _, c := range cases {
		got := Detect(c.head, c.ext)
		s := ""
		if got.DetectedExtension != nil {
			s = *got.DetectedExtension
		}
		if got.MimeType != c.mime || got.ExtensionMatches != c.matches || s != c.suggest || got.Text != c.text {
			t.Errorf("%s: got %+v (suggest %q)", c.name, got, s)
		}
	}
}

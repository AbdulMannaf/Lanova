package thumbs

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func writeImage(t *testing.T, path string, w, h int) {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.RGBA{uint8(x), uint8(y), 128, 255})
		}
	}
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if filepath.Ext(path) == ".png" {
		err = png.Encode(f, img)
	} else {
		err = jpeg.Encode(f, img, nil)
	}
	if err != nil {
		t.Fatal(err)
	}
}

func get(t *testing.T, g *Generator, path string, edge int) (Result, error) {
	t.Helper()
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	return g.Get(context.Background(), path, filepath.Base(path), info, edge)
}

func dims(t *testing.T, res Result) (int, int) {
	t.Helper()
	cfg, _, err := image.DecodeConfig(bytes.NewReader(res.Data))
	if err != nil {
		t.Fatal(err)
	}
	return cfg.Width, cfg.Height
}

func TestResizeKeepsAspect(t *testing.T) {
	dir := t.TempDir()
	g := New(filepath.Join(dir, "cache"), 1<<20)
	for _, name := range []string{"wide.jpg", "tall.png"} {
		p := filepath.Join(dir, name)
		if name == "wide.jpg" {
			writeImage(t, p, 1600, 900)
		} else {
			writeImage(t, p, 600, 1200)
		}
		res, err := get(t, g, p, 320)
		if err != nil {
			t.Fatal(err)
		}
		if res.ContentType != "image/jpeg" {
			t.Fatalf("%s: content type %s", name, res.ContentType)
		}
		w, h := dims(t, res)
		if name == "wide.jpg" && (w != 320 || h != 180) {
			t.Fatalf("wide: %dx%d", w, h)
		}
		if name == "tall.png" && (w != 160 || h != 320) {
			t.Fatalf("tall: %dx%d", w, h)
		}
	}
}

func TestNoUpscale(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "small.png")
	writeImage(t, p, 100, 50)
	res, err := get(t, New("", 0), p, 1024)
	if err != nil {
		t.Fatal(err)
	}
	if w, h := dims(t, res); w != 100 || h != 50 {
		t.Fatalf("got %dx%d", w, h)
	}
}

func TestCacheHit(t *testing.T) {
	dir := t.TempDir()
	cache := filepath.Join(dir, "cache")
	p := filepath.Join(dir, "a.jpg")
	writeImage(t, p, 800, 800)
	g := New(cache, 1<<20)
	first, err := get(t, g, p, 200)
	if err != nil {
		t.Fatal(err)
	}
	info, _ := os.Stat(p)
	key := Key(p, info.ModTime(), info.Size(), 200)
	if _, err := os.Stat(g.cachePath(key)); err != nil {
		t.Fatal("not cached:", err)
	}
	// Break the source: a second generator must still answer from the disk cache.
	os.WriteFile(g.cachePath(key), append([]byte("image/jpeg\n"), []byte("cached")...), 0o600)
	second, err := New(cache, 1<<20).Get(context.Background(), p, "a.jpg", info, 200)
	if err != nil || string(second.Data) != "cached" || len(first.Data) == 0 {
		t.Fatalf("cache miss: %v %q", err, second.Data)
	}
}

func TestUnsupported(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "notes.txt")
	os.WriteFile(p, []byte("hello"), 0o644)
	if _, err := get(t, New("", 0), p, 320); !errors.Is(err, ErrNoPreview) {
		t.Fatalf("want ErrNoPreview, got %v", err)
	}
	bad := filepath.Join(dir, "broken.jpg")
	os.WriteFile(bad, []byte("not a jpeg"), 0o644)
	if _, err := get(t, New("", 0), bad, 320); !errors.Is(err, ErrNoPreview) {
		t.Fatalf("broken: want ErrNoPreview, got %v", err)
	}
}

func TestExifOrientation(t *testing.T) {
	// A minimal APP1 Exif segment (little endian) with orientation 6.
	tiff := []byte("II*\x00\x08\x00\x00\x00\x01\x00\x12\x01\x03\x00\x01\x00\x00\x00\x06\x00\x00\x00\x00\x00\x00\x00")
	app1 := append([]byte("Exif\x00\x00"), tiff...)
	seg := []byte{0xFF, 0xE1, 0, 0}
	binary.BigEndian.PutUint16(seg[2:], uint16(len(app1)+2))
	var buf bytes.Buffer
	img := image.NewRGBA(image.Rect(0, 0, 400, 200))
	jpeg.Encode(&buf, img, nil)
	b := buf.Bytes()
	withExif := append(append(append([]byte{}, b[:2]...), append(seg, app1...)...), b[2:]...)
	if o := jpegOrientation(withExif); o != 6 {
		t.Fatalf("orientation %d", o)
	}
	p := filepath.Join(t.TempDir(), "rot.jpg")
	os.WriteFile(p, withExif, 0o644)
	res, err := get(t, New("", 0), p, 100)
	if err != nil {
		t.Fatal(err)
	}
	if w, h := dims(t, res); w != 50 || h != 100 {
		t.Fatalf("rotated thumbnail %dx%d, want 50x100", w, h)
	}
}

func TestClean(t *testing.T) {
	dir := t.TempDir()
	g := New(dir, 1000)
	for i := 0; i < 10; i++ {
		key := Key("x", time.Unix(0, 0), int64(i), 64)
		g.writeCache(key, Result{Data: make([]byte, 200), ContentType: "image/jpeg"})
	}
	g.Clean()
	var total int64
	filepath.Walk(dir, func(_ string, info os.FileInfo, _ error) error {
		if info != nil && !info.IsDir() {
			total += info.Size()
		}
		return nil
	})
	if total > 800 {
		t.Fatalf("cache still %d bytes", total)
	}
}

// TestSample checks a real file through every generator: LANOVA_THUMB_SAMPLE=<path>.
func TestSample(t *testing.T) {
	p := os.Getenv("LANOVA_THUMB_SAMPLE")
	if p == "" {
		t.Skip("set LANOVA_THUMB_SAMPLE")
	}
	img, err := osThumbnail(context.Background(), p, 256)
	if err != nil {
		t.Logf("system thumbnailer: %v", err)
	} else {
		t.Logf("system thumbnailer: %v", img.Bounds())
	}
	if img, err := ffmpegThumbnail(context.Background(), p, filepath.Ext(p), 256); err != nil {
		t.Logf("ffmpeg: %v", err)
	} else {
		t.Logf("ffmpeg: %v", img.Bounds())
	}
	res, err := get(t, New("", 0), p, 256)
	if err != nil {
		t.Fatal(err)
	}
	w, h := dims(t, res)
	t.Logf("thumbnail %dx%d, %d bytes", w, h, len(res.Data))
}

// HEIC goes through ffmpeg (Go has no decoder); skipped where ffmpeg is not installed.
func TestHEIC(t *testing.T) {
	if ffmpegBin() == "" {
		t.Skip("ffmpeg not installed")
	}
	res, err := get(t, New("", 0), filepath.Join("testdata", "sample.heic"), 256)
	if err != nil {
		t.Fatalf("heic: %v", err)
	}
	img, err := jpeg.Decode(bytes.NewReader(res.Data))
	if err != nil {
		t.Fatalf("not a JPEG: %v", err)
	}
	if b := img.Bounds(); b.Dx() != 256 || b.Dy() != 171 {
		t.Fatalf("want 256x171, got %v", b)
	}
}

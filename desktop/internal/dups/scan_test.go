package dups

import (
	"bytes"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"math"
	"os"
	"path/filepath"
	"testing"
	"time"

	"lanova/desktop/internal/fsx"
)

func write(t *testing.T, path string, b []byte) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, b, 0o644); err != nil {
		t.Fatal(err)
	}
}

func wait(t *testing.T, m *Manager, id string) (Scan, []Group) {
	t.Helper()
	for range 600 {
		s, g, err := m.Get(1, id)
		if err != nil {
			t.Fatal(err)
		}
		if !active(s.Status) {
			return s, g
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("scan did not finish")
	return Scan{}, nil
}

func run(t *testing.T, root, mode string) (Scan, []Group) {
	t.Helper()
	m := NewManager()
	s := m.Start(1, []string{"x"}, []string{"x"}, mode, nil, 0, fsx.NewSandbox(false, []string{root}), []string{root})
	return wait(t, m, s.ID)
}

func TestExact(t *testing.T) {
	root := t.TempDir()
	big := bytes.Repeat([]byte("lanova"), 40_000) // > 64 KiB
	tail := append(bytes.Clone(big[:len(big)-1]), '!')
	write(t, filepath.Join(root, "a.bin"), big)
	write(t, filepath.Join(root, "deep", "er", "renamed.dat"), big)
	write(t, filepath.Join(root, "same-size-other-tail.bin"), tail)
	write(t, filepath.Join(root, "s1.txt"), []byte("hello"))
	write(t, filepath.Join(root, "x", "s2.txt"), []byte("hello"))
	write(t, filepath.Join(root, "s3.txt"), []byte("world"))
	write(t, filepath.Join(root, "empty1"), nil)
	write(t, filepath.Join(root, "empty2"), nil)
	write(t, filepath.Join(root, ".lanova-trash", "t.txt"), []byte("hello"))
	write(t, filepath.Join(root, ".git", "h.txt"), []byte("hello"))

	s, g := run(t, root, "exact")
	if s.Status != "done" || len(g) != 2 || s.GroupCount != 2 || s.DuplicateCount != 2 || s.ReclaimableBytes != int64(len(big)+5) {
		t.Fatalf("scan = %+v groups = %+v", s, g)
	}
	if len(g[0].Items) != 2 || g[0].Items[0].Size != int64(len(big)) || !g[0].Exact || len(g[1].Items) != 2 {
		t.Fatalf("groups = %+v", g)
	}
	if s.Processed != s.Total {
		t.Fatalf("progress %d/%d", s.Processed, s.Total)
	}
}

func TestHardLinksAreOneFile(t *testing.T) {
	root := t.TempDir()
	a := filepath.Join(root, "a.txt")
	write(t, a, []byte("linked content"))
	if err := os.Link(a, filepath.Join(root, "b.txt")); err != nil {
		t.Skip(err)
	}
	if s, g := run(t, root, "exact"); len(g) != 0 {
		t.Fatalf("%+v %+v", s, g)
	}
}

// scene draws a smooth synthetic photo; seed changes its content.
func scene(w, h int, seed float64, bright float64) *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		for x := range w {
			fx, fy := float64(x)/float64(w), float64(y)/float64(h)
			a := 0.5 + 0.5*math.Sin(seed*3+fx*9+math.Cos(fy*7*seed))
			b := 0.5 + 0.5*math.Cos(seed*5+fy*8+fx*4*seed)
			v := func(f float64) uint8 { return uint8(math.Max(0, math.Min(255, f*220+bright))) }
			img.Set(x, y, color.RGBA{v(a), v(b), v((a + b) / 2), 255})
		}
	}
	return img
}

func saveJPEG(t *testing.T, path string, img image.Image, q int) {
	var b bytes.Buffer
	if err := jpeg.Encode(&b, img, &jpeg.Options{Quality: q}); err != nil {
		t.Fatal(err)
	}
	write(t, path, b.Bytes())
}

func savePNG(t *testing.T, path string, img image.Image) {
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	write(t, path, b.Bytes())
}

func TestVisual(t *testing.T) {
	root := t.TempDir()
	savePNG(t, filepath.Join(root, "original.png"), scene(900, 600, 1, 10))
	saveJPEG(t, filepath.Join(root, "small.jpg"), scene(300, 200, 1, 10), 35)
	saveJPEG(t, filepath.Join(root, "brighter.jpg"), scene(900, 600, 1, 22), 80)
	b, _ := os.ReadFile(filepath.Join(root, "small.jpg"))
	write(t, filepath.Join(root, "sub", "copy of small.jpg"), b)
	savePNG(t, filepath.Join(root, "other.png"), scene(900, 600, 2.3, 10))
	savePNG(t, filepath.Join(root, "stretched.png"), scene(600, 600, 1, 10)) // other aspect ratio
	flat := image.NewRGBA(image.Rect(0, 0, 100, 100))
	savePNG(t, filepath.Join(root, "flat1.png"), flat)
	savePNG(t, filepath.Join(root, "flat2.png"), flat)
	write(t, filepath.Join(root, "broken.jpg"), []byte("not an image"))

	s, g := run(t, root, "visual")
	if s.Status != "done" || len(g) != 1 || s.Skipped != 1 {
		t.Fatalf("scan = %+v groups = %+v", s, g)
	}
	it := g[0].Items
	if len(it) != 4 || g[0].Exact || filepath.Base(it[0].Path) != "original.png" || it[0].Width != 900 || it[0].Similarity != 100 {
		t.Fatalf("items = %+v", it)
	}
	twins := 0
	for _, e := range it {
		if e.Similarity < 90 {
			t.Errorf("%s similarity %d", e.Path, e.Similarity)
		}
		if e.ExactSet != 0 {
			twins++
		}
	}
	if twins != 2 {
		t.Fatalf("byte-identical members = %d, want 2", twins)
	}
}

// A rotated pixel grid plus the EXIF tag must look like the upright picture.
func TestOrientation(t *testing.T) {
	up := sample(scene(120, 80, 1, 10))
	want, err := compute(up)
	if err != nil {
		t.Fatal(err)
	}
	// Orientation 6 = stored turned 90 degrees counter-clockwise; build it with the inverse (8).
	got, err := compute(up.orient(8).orient(6))
	if err != nil || want.distance(got) != 0 {
		t.Fatalf("distance %d %v", want.distance(got), err)
	}
	exif := []byte("\xff\xd8\xff\xe1\x00\x22Exif\x00\x00II*\x00\x08\x00\x00\x00\x01\x00\x12\x01\x03\x00\x01\x00\x00\x00\x06\x00\x00\x00\x00\x00\x00\x00")
	if o := jpegOrientation(exif); o != 6 {
		t.Fatalf("orientation = %d", o)
	}
	for i := range exif { // truncated headers must not panic
		jpegOrientation(exif[:i])
	}
}

func TestStatesOwnershipAndLimits(t *testing.T) {
	root := t.TempDir()
	for _, n := range []string{"a", "b", "c", "d"} {
		write(t, filepath.Join(root, n), []byte("same"))
	}
	m := NewManager()
	m.Limits.Files = 3
	sb := fsx.NewSandbox(false, []string{root})
	m.slots <- struct{}{} // both workers busy
	m.slots <- struct{}{}
	s := m.Start(1, []string{"x"}, []string{"x"}, "exact", nil, 0, sb, []string{root})
	if s.Status != "queued" {
		t.Fatal(s.Status)
	}
	if _, _, err := m.Get(2, s.ID); err != ErrNotFound {
		t.Fatal("another user sees the scan")
	}
	if _, err := m.Control(1, s.ID, "resume"); err != ErrState {
		t.Fatal("resumed a queued scan")
	}
	if p, _ := m.Control(1, s.ID, "pause"); p.Status != "paused" {
		t.Fatal(p.Status)
	}
	<-m.slots
	time.Sleep(50 * time.Millisecond)
	if p, _, _ := m.Get(1, s.ID); p.Status != "paused" || p.FilesFound != 0 {
		t.Fatalf("paused scan went on: %+v", p)
	}
	if _, err := m.Control(1, s.ID, "resume"); err != nil {
		t.Fatal(err)
	}
	done, g := wait(t, m, s.ID)
	if done.Status != "done" || !done.Truncated || len(g) != 1 || len(g[0].Items) != 3 {
		t.Fatalf("%+v %+v", done, g)
	}
	if _, err := m.Control(1, s.ID, "cancel"); err != ErrState {
		t.Fatal("cancelled a finished scan")
	}
	m.slots <- struct{}{}
	// Paused scans give their slot back: with one slot left, the second scan still runs.
	a := m.Start(1, []string{"x"}, []string{"x"}, "exact", nil, 0, sb, []string{root})
	m.Control(1, a.ID, "pause")
	<-m.slots
	b := m.Start(1, []string{"x"}, []string{"x"}, "exact", nil, 0, sb, []string{root})
	if x, _ := wait(t, m, b.ID); x.Status != "done" {
		t.Fatalf("blocked by a paused scan: %+v", x)
	}
	m.Control(1, a.ID, "resume")
	wait(t, m, a.ID)
	if m.Delete(1, a.ID) != nil || m.Delete(1, b.ID) != nil {
		t.Fatal("delete")
	}
	m.slots <- struct{}{}
	c := m.Start(1, []string{"x"}, []string{"x"}, "exact", nil, 0, sb, []string{root})
	if x, _ := m.Control(1, c.ID, "cancel"); x.Status != "cancelled" || x.FinishedAt == nil {
		t.Fatalf("%+v", x)
	}
	if m.Delete(1, c.ID) != nil || len(m.List(1)) != 1 {
		t.Fatal("delete")
	}
}

func TestKeepsTenScansPerUser(t *testing.T) {
	root := t.TempDir()
	m := NewManager()
	sb := fsx.NewSandbox(false, []string{root})
	for range 12 {
		wait(t, m, m.Start(1, []string{"x"}, []string{"x"}, "exact", nil, 0, sb, []string{root}).ID)
	}
	if n := len(m.List(1)); n != 10 || len(m.List(1)) != 10 {
		t.Fatalf("kept %d scans", n)
	}
}

func TestRematchAfterBestIsGone(t *testing.T) {
	root := t.TempDir()
	savePNG(t, filepath.Join(root, "a.png"), scene(900, 600, 1, 10))
	saveJPEG(t, filepath.Join(root, "b.jpg"), scene(600, 400, 1, 10), 60)
	saveJPEG(t, filepath.Join(root, "c.jpg"), scene(300, 200, 1, 10), 35)
	_, g := run(t, root, "visual")
	left := Rematch(g[0].Items[1:])
	if len(left) != 2 || left[0].Similarity != 100 {
		t.Fatalf("%+v", left)
	}
}

func TestRoots(t *testing.T) {
	a := filepath.Join(t.TempDir(), "a")
	got := Roots([]string{filepath.Join(a, "b"), a, a, a + "b"})
	if len(got) != 2 || got[0] != a || got[1] != a+"b" {
		t.Fatalf("%v", got)
	}
}

func TestEmpty(t *testing.T) {
	root := t.TempDir()
	mk := func(p string) {
		if err := os.MkdirAll(filepath.Join(root, p), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	mk("a/b/c")      // nested: only a is listed
	mk("full/inner") // full has a file; inner is listed
	write(t, filepath.Join(root, "full", "x.txt"), []byte("x"))
	write(t, filepath.Join(root, "hid", ".keep"), nil) // hidden file is content, not listed
	write(t, filepath.Join(root, "zero.txt"), nil)
	write(t, filepath.Join(root, ".lanova-trash", "z"), nil)

	m := NewManager()
	sb := fsx.NewSandbox(false, []string{root})
	s, g := wait(t, m, m.Start(1, []string{"x"}, []string{"x"}, "empty", []string{"files", "folders"}, 0, sb, []string{root}).ID)
	if s.Status != "done" || len(g) != 2 || s.GroupCount != 2 || s.DuplicateCount != 3 || s.ReclaimableBytes != 0 || s.Phase != "listing" {
		t.Fatalf("scan = %+v groups = %+v", s, g)
	}
	if g[0].Kind != "emptyFile" || len(g[0].Items) != 1 || g[0].Items[0].Path != filepath.Join(root, "zero.txt") {
		t.Fatalf("files = %+v", g[0])
	}
	if g[1].Kind != "emptyFolder" || len(g[1].Items) != 2 || g[1].Items[0].Path != filepath.Join(root, "a") || g[1].Items[1].Path != filepath.Join(root, "full", "inner") || !g[1].Items[0].Dir {
		t.Fatalf("folders = %+v", g[1])
	}

	// The chosen folder is never listed, even when it is empty.
	only := filepath.Join(root, "a")
	s, g = wait(t, m, m.Start(1, []string{"x"}, []string{"x"}, "empty", []string{"folders"}, 0, sb, []string{only}).ID)
	if len(g) != 1 || len(g[0].Items) != 1 || g[0].Items[0].Path != filepath.Join(only, "b") {
		t.Fatalf("chosen root: %+v", g)
	}
	empty := filepath.Join(root, "full", "inner")
	if _, g = wait(t, m, m.Start(1, []string{"x"}, []string{"x"}, "empty", []string{"folders"}, 0, sb, []string{empty}).ID); len(g) != 0 {
		t.Fatalf("empty chosen root listed: %+v", g)
	}
	if !StillEmpty(filepath.Join(root, "a")) || StillEmpty(filepath.Join(root, "hid")) {
		t.Fatal("StillEmpty")
	}
}

func TestLarge(t *testing.T) {
	root := t.TempDir()
	write(t, filepath.Join(root, "small.bin"), make([]byte, 10))
	write(t, filepath.Join(root, "b", "mid.bin"), make([]byte, 200))
	write(t, filepath.Join(root, "a", "mid.bin"), make([]byte, 200))
	write(t, filepath.Join(root, "big.bin"), make([]byte, 500))
	write(t, filepath.Join(root, ".hidden.bin"), make([]byte, 900))
	write(t, filepath.Join(root, ".lanova-trash", "t.bin"), make([]byte, 900))
	if err := os.Link(filepath.Join(root, "big.bin"), filepath.Join(root, "z-link.bin")); err != nil {
		t.Log("no hard links:", err)
	}

	m := NewManager()
	sb := fsx.NewSandbox(false, []string{root})
	s, g := wait(t, m, m.Start(1, []string{"x"}, []string{"x"}, "large", nil, 100, sb, []string{root}).ID)
	if s.Status != "done" || s.Phase != "listing" || len(g) != 1 || s.GroupCount != 1 || s.DuplicateCount != 3 || s.ReclaimableBytes != 900 || s.Truncated || s.MinSize == nil || *s.MinSize != 100 {
		t.Fatalf("scan = %+v groups = %+v", s, g)
	}
	want := []string{filepath.Join(root, "big.bin"), filepath.Join(root, "a", "mid.bin"), filepath.Join(root, "b", "mid.bin")}
	if g[0].ID != "large" || g[0].Kind != "largeFile" {
		t.Fatalf("group = %+v", g[0])
	}
	for i, p := range want {
		if g[0].Items[i].Path != p || g[0].Items[i].Similarity != 100 {
			t.Fatalf("item %d = %+v", i, g[0].Items[i])
		}
	}

	// Limit: the largest files only.
	m.Limits.Large = 2
	s, g = wait(t, m, m.Start(1, []string{"x"}, []string{"x"}, "large", nil, 100, sb, []string{root}).ID)
	if !s.Truncated || len(g[0].Items) != 2 || g[0].Items[0].Path != want[0] || s.ReclaimableBytes != 700 {
		t.Fatalf("limited: %+v %+v", s, g)
	}

	// Nothing big enough: no group; other modes have no minSize.
	s, g = wait(t, m, m.Start(1, []string{"x"}, []string{"x"}, "large", nil, 1000, sb, []string{root}).ID)
	if len(g) != 0 || s.GroupCount != 0 {
		t.Fatalf("none: %+v %+v", s, g)
	}
	if s, _ := run(t, root, "exact"); s.MinSize != nil {
		t.Fatal("exact scan has minSize")
	}
}

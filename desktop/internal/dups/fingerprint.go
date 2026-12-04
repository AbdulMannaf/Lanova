// Package dups finds duplicate files in the background: byte-identical files
// and visually similar images (docs/API.md "Duplicate scans"). It only reads.
package dups

import (
	"bufio"
	"encoding/binary"
	"errors"
	"fmt"
	"image"
	_ "image/gif" // decoders register themselves
	_ "image/jpeg"
	_ "image/png"
	"io"
	"math"
	"math/bits"
	"os"
	"sync"

	_ "golang.org/x/image/bmp"
	_ "golang.org/x/image/tiff"
	_ "golang.org/x/image/webp"
)

// The fingerprint rules are part of the API contract: keep them identical to
// the Android host.
const (
	maxPixels     = 100_000_000
	bigPixels     = 30_000_000 // decoded one at a time to bound memory
	sampleSide    = 512
	minSide       = 9
	minGreySpan   = 12
	bitDelta      = 2
	maxBits       = 12
	maxAspectDiff = 0.06
	maxColorDiff  = 28
)

// imageExts are the formats with a registered decoder.
var imageExts = map[string]bool{"jpg": true, "jpeg": true, "jpe": true, "jfif": true, "png": true, "gif": true, "webp": true, "bmp": true, "tif": true, "tiff": true}

var errNotComparable = errors.New("image is too small or too uniform to compare")

type fingerprint struct {
	h, v       uint64 // horizontal and vertical differences
	r, g, b    float64
	width, hgt int // displayed size (EXIF orientation applied)
}

// distance is the number of differing bits (0-128).
func (a fingerprint) distance(b fingerprint) int {
	return bits.OnesCount64(a.h^b.h) + bits.OnesCount64(a.v^b.v)
}

func (a fingerprint) matches(b fingerprint) bool {
	if a.distance(b) > maxBits {
		return false
	}
	ra, rb := float64(a.width)/float64(a.hgt), float64(b.width)/float64(b.hgt)
	if math.Abs(ra-rb)/math.Max(ra, rb) > maxAspectDiff {
		return false
	}
	return math.Abs(a.r-b.r) <= maxColorDiff && math.Abs(a.g-b.g) <= maxColorDiff && math.Abs(a.b-b.b) <= maxColorDiff
}

func (a fingerprint) similarity(b fingerprint) int {
	return int(math.Round(100 * (1 - float64(a.distance(b))/128)))
}

// pixels is a small RGB image (3 bytes per pixel).
type pixels struct {
	w, h int
	rgb  []uint8
}

// boxGrey averages the image into cols x rows grey cells.
func (p pixels) boxGrey(cols, rows int) []float64 {
	out := make([]float64, cols*rows)
	for cy := 0; cy < rows; cy++ {
		y0, y1 := cy*p.h/rows, (cy+1)*p.h/rows
		for cx := 0; cx < cols; cx++ {
			x0, x1 := cx*p.w/cols, (cx+1)*p.w/cols
			sum := 0.0
			for y := y0; y < y1; y++ {
				for x := x0; x < x1; x++ {
					i := (y*p.w + x) * 3
					sum += 0.299*float64(p.rgb[i]) + 0.587*float64(p.rgb[i+1]) + 0.114*float64(p.rgb[i+2])
				}
			}
			out[cy*cols+cx] = sum / float64((y1-y0)*(x1-x0))
		}
	}
	return out
}

// compute builds the fingerprint of a sampled image.
func compute(p pixels) (fingerprint, error) {
	var f fingerprint
	if p.w < minSide || p.h < minSide {
		return f, errNotComparable
	}
	g := p.boxGrey(9, 8)
	lo, hi := g[0], g[0]
	for _, x := range g {
		lo, hi = math.Min(lo, x), math.Max(hi, x)
	}
	if hi-lo < minGreySpan {
		return f, errNotComparable
	}
	for y := 0; y < 8; y++ {
		for x := 0; x < 8; x++ {
			if g[y*9+x]-g[y*9+x+1] > bitDelta {
				f.h |= 1 << (y*8 + x)
			}
		}
	}
	v := p.boxGrey(8, 9)
	for y := 0; y < 8; y++ {
		for x := 0; x < 8; x++ {
			if v[y*8+x]-v[(y+1)*8+x] > bitDelta {
				f.v |= 1 << (y*8 + x)
			}
		}
	}
	n := float64(p.w * p.h)
	for i := 0; i < len(p.rgb); i += 3 {
		f.r += float64(p.rgb[i])
		f.g += float64(p.rgb[i+1])
		f.b += float64(p.rgb[i+2])
	}
	f.r, f.g, f.b = f.r/n, f.g/n, f.b/n
	return f, nil
}

// sample shrinks an image to at most sampleSide pixels per side, flattened on white.
func sample(img image.Image) pixels {
	b := img.Bounds()
	step := max(1, (max(b.Dx(), b.Dy())+sampleSide-1)/sampleSide)
	// Small sides keep every pixel so that panoramas stay comparable.
	sx, sy := min(step, max(1, b.Dx()/64)), min(step, max(1, b.Dy()/64))
	p := pixels{w: (b.Dx() + sx - 1) / sx, h: (b.Dy() + sy - 1) / sy}
	p.rgb = make([]uint8, 0, p.w*p.h*3)
	// Each sample averages up to 4x4 points spread over its block: close to a full
	// average (like Android's decoder) at a fraction of the cost.
	dx, dy := max(1, sx/4), max(1, sy/4)
	for y := b.Min.Y; y < b.Max.Y; y += sy {
		for x := b.Min.X; x < b.Max.X; x += sx {
			var sr, sg, sb, n uint32
			for v := y; v < min(y+sy, b.Max.Y); v += dy {
				for u := x; u < min(x+sx, b.Max.X); u += dx {
					r, g, bl, a := img.At(u, v).RGBA() // premultiplied
					w := 0xffff - a
					sr, sg, sb, n = sr+(r+w)>>8, sg+(g+w)>>8, sb+(bl+w)>>8, n+1
				}
			}
			p.rgb = append(p.rgb, uint8(sr/n), uint8(sg/n), uint8(sb/n))
		}
	}
	return p
}

// orient applies an EXIF orientation (1-8).
func (p pixels) orient(o int) pixels {
	if o < 2 || o > 8 {
		return p
	}
	q := pixels{w: p.w, h: p.h, rgb: make([]uint8, len(p.rgb))}
	if o >= 5 {
		q.w, q.h = p.h, p.w
	}
	for y := 0; y < q.h; y++ {
		for x := 0; x < q.w; x++ {
			var sx, sy int
			switch o {
			case 2:
				sx, sy = p.w-1-x, y
			case 3:
				sx, sy = p.w-1-x, p.h-1-y
			case 4:
				sx, sy = x, p.h-1-y
			case 5:
				sx, sy = y, x
			case 6:
				sx, sy = y, p.h-1-x
			case 7:
				sx, sy = p.w-1-y, p.h-1-x
			case 8:
				sx, sy = p.w-1-y, x
			}
			copy(q.rgb[(y*q.w+x)*3:(y*q.w+x)*3+3], p.rgb[(sy*p.w+sx)*3:])
		}
	}
	return q
}

var bigImage sync.Mutex

// fingerprintFile decodes an image. Damaged files must never take the host down.
func fingerprintFile(path string) (f fingerprint, err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("image decoder failed: %v", r)
		}
	}()
	file, err := os.Open(path)
	if err != nil {
		return f, err
	}
	defer file.Close()
	cfg, format, err := image.DecodeConfig(bufio.NewReader(file))
	if err != nil {
		return f, err
	}
	px := int64(cfg.Width) * int64(cfg.Height)
	if cfg.Width <= 0 || cfg.Height <= 0 || px > maxPixels {
		return f, errors.New("image is too large")
	}
	if px > bigPixels {
		bigImage.Lock()
		defer bigImage.Unlock()
	}
	o := 1
	if format == "jpeg" {
		head := make([]byte, 64<<10)
		n, _ := file.ReadAt(head, 0)
		o = jpegOrientation(head[:n])
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return f, err
	}
	img, _, err := image.Decode(bufio.NewReaderSize(file, 256<<10))
	if err != nil {
		return f, err
	}
	if f, err = compute(sample(img).orient(o)); err != nil {
		return f, err
	}
	f.width, f.hgt = cfg.Width, cfg.Height
	if o >= 5 {
		f.width, f.hgt = cfg.Height, cfg.Width
	}
	return f, nil
}

// jpegOrientation reads the EXIF orientation tag (1 when absent or damaged).
func jpegOrientation(b []byte) int {
	if len(b) < 4 || b[0] != 0xff || b[1] != 0xd8 {
		return 1
	}
	for i := 2; i+4 <= len(b) && b[i] == 0xff; {
		marker, size := b[i+1], int(binary.BigEndian.Uint16(b[i+2:]))
		if marker == 0xda || size < 2 {
			return 1
		}
		seg := b[min(i+4, len(b)):min(i+2+size, len(b))]
		if marker == 0xe1 && len(seg) > 14 && string(seg[:4]) == "Exif" {
			return tiffOrientation(seg[6:])
		}
		i += 2 + size
	}
	return 1
}

func tiffOrientation(t []byte) int {
	var bo binary.ByteOrder = binary.BigEndian
	if string(t[:2]) == "II" {
		bo = binary.LittleEndian
	}
	off := int64(bo.Uint32(t[4:]))
	if off+2 > int64(len(t)) {
		return 1
	}
	n := int(bo.Uint16(t[off:]))
	for i := 0; i < n; i++ {
		e := off + 2 + int64(i)*12
		if e+12 > int64(len(t)) {
			return 1
		}
		if bo.Uint16(t[e:]) == 0x0112 {
			if o := int(bo.Uint16(t[e+8:])); o >= 1 && o <= 8 {
				return o
			}
			return 1
		}
	}
	return 1
}

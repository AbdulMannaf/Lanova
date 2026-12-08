package thumbs

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"errors"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"io"
	"os"

	"golang.org/x/image/bmp"
	"golang.org/x/image/draw"
	"golang.org/x/image/tiff"
	"golang.org/x/image/webp"
)

var errTooLarge = errors.New("image too large")

type codec struct {
	decode func(io.Reader) (image.Image, error)
	config func(io.Reader) (image.Config, error)
	mime   string
}

var codecs = map[string]codec{
	".jpg":  {jpeg.Decode, jpeg.DecodeConfig, "image/jpeg"},
	".jpeg": {jpeg.Decode, jpeg.DecodeConfig, "image/jpeg"},
	".jfif": {jpeg.Decode, jpeg.DecodeConfig, "image/jpeg"},
	".png":  {png.Decode, png.DecodeConfig, "image/png"},
	".gif":  {gif.Decode, gif.DecodeConfig, "image/gif"}, // first frame
	".webp": {webp.Decode, webp.DecodeConfig, "image/webp"},
	".bmp":  {bmp.Decode, bmp.DecodeConfig, ""},
	".tif":  {tiff.Decode, tiff.DecodeConfig, ""},
	".tiff": {tiff.Decode, tiff.DecodeConfig, ""},
}

func isImage(ext string) bool { _, ok := codecs[ext]; return ok }

// passthrough returns a small browser-friendly image unchanged when it already fits.
func passthrough(path string, info os.FileInfo, ext string, edge int) (Result, bool) {
	c := codecs[ext]
	if c.mime == "" || info.Size() > passthroughMax {
		return Result{}, false
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return Result{}, false
	}
	cfg, err := c.config(bytes.NewReader(b))
	if err != nil || cfg.Width > edge || cfg.Height > edge {
		return Result{}, false
	}
	if c.mime == "image/jpeg" && jpegOrientation(b) > 1 {
		return Result{}, false // needs rotating
	}
	return Result{Data: b, ContentType: c.mime}, true
}

// decodeImage returns the image and its EXIF orientation (applied after resizing, which is cheaper).
func decodeImage(path, ext string) (image.Image, int, error) {
	c := codecs[ext]
	f, err := os.Open(path)
	if err != nil {
		return nil, 1, err
	}
	defer f.Close()
	cfg, err := c.config(bufio.NewReader(f))
	if err != nil {
		return nil, 1, err
	}
	if int64(cfg.Width)*int64(cfg.Height) > maxPixels {
		return nil, 1, errTooLarge
	}
	orient := 1
	if c.mime == "image/jpeg" {
		head := make([]byte, 128<<10)
		n, _ := f.ReadAt(head, 0)
		orient = jpegOrientation(head[:n])
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return nil, 1, err
	}
	img, err := c.decode(bufio.NewReaderSize(f, 64<<10))
	if err != nil {
		return nil, 1, err
	}
	return img, orient, nil
}

// resize scales img so its longest edge is at most edge (never larger) onto a white background.
func resize(img image.Image, edge int) image.Image {
	b := img.Bounds()
	w, h := b.Dx(), b.Dy()
	if w <= 0 || h <= 0 {
		return image.NewRGBA(image.Rect(0, 0, 1, 1))
	}
	nw, nh := w, h
	if w > edge || h > edge {
		if w >= h {
			nw, nh = edge, max(1, int(float64(h)*float64(edge)/float64(w)+0.5))
		} else {
			nw, nh = max(1, int(float64(w)*float64(edge)/float64(h)+0.5)), edge
		}
	}
	src := img
	// Big reductions: a fast pass to twice the target, then a good one.
	if w > 2*nw*2 {
		mid := image.NewRGBA(image.Rect(0, 0, nw*2, nh*2))
		draw.ApproxBiLinear.Scale(mid, mid.Bounds(), src, b, draw.Src, nil)
		src, b = mid, mid.Bounds()
	}
	dst := image.NewRGBA(image.Rect(0, 0, nw, nh))
	draw.Draw(dst, dst.Bounds(), image.NewUniform(color.White), image.Point{}, draw.Src)
	if nw == b.Dx() && nh == b.Dy() {
		draw.Draw(dst, dst.Bounds(), src, b.Min, draw.Over)
	} else {
		draw.CatmullRom.Scale(dst, dst.Bounds(), src, b, draw.Over, nil)
	}
	return dst
}

// ---- EXIF orientation ----

// jpegOrientation reads the EXIF orientation tag (1..8) from the start of a JPEG; 1 when absent.
func jpegOrientation(b []byte) int {
	if len(b) < 4 || b[0] != 0xFF || b[1] != 0xD8 {
		return 1
	}
	i := 2
	for i+4 <= len(b) {
		if b[i] != 0xFF {
			return 1
		}
		marker := b[i+1]
		if marker == 0xD8 || (marker >= 0xD0 && marker <= 0xD7) || marker == 0x01 {
			i += 2
			continue
		}
		if marker == 0xDA || marker == 0xD9 { // image data starts: no EXIF before it
			return 1
		}
		n := int(binary.BigEndian.Uint16(b[i+2:]))
		seg := i + 4
		end := i + 2 + n
		if n < 2 || end > len(b) {
			return 1
		}
		if marker == 0xE1 && end-seg >= 14 && string(b[seg:seg+6]) == "Exif\x00\x00" {
			return tiffOrientation(b[seg+6 : end])
		}
		i = end
	}
	return 1
}

func tiffOrientation(t []byte) int {
	if len(t) < 8 {
		return 1
	}
	var bo binary.ByteOrder
	switch string(t[:2]) {
	case "II":
		bo = binary.LittleEndian
	case "MM":
		bo = binary.BigEndian
	default:
		return 1
	}
	off := int(bo.Uint32(t[4:]))
	if off < 8 || off+2 > len(t) {
		return 1
	}
	count := int(bo.Uint16(t[off:]))
	for k := 0; k < count; k++ {
		e := off + 2 + k*12
		if e+12 > len(t) {
			return 1
		}
		if bo.Uint16(t[e:]) == 0x0112 {
			v := int(bo.Uint16(t[e+8:]))
			if v >= 1 && v <= 8 {
				return v
			}
			return 1
		}
	}
	return 1
}

// orientImage applies an EXIF orientation so the image displays upright.
func orientImage(img image.Image, o int) image.Image {
	if o <= 1 || o > 8 {
		return img
	}
	b := img.Bounds()
	w, h := b.Dx(), b.Dy()
	swap := o >= 5
	dw, dh := w, h
	if swap {
		dw, dh = h, w
	}
	dst := image.NewRGBA(image.Rect(0, 0, dw, dh))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			var dx, dy int
			switch o {
			case 2:
				dx, dy = w-1-x, y
			case 3:
				dx, dy = w-1-x, h-1-y
			case 4:
				dx, dy = x, h-1-y
			case 5:
				dx, dy = y, x
			case 6:
				dx, dy = h-1-y, x
			case 7:
				dx, dy = h-1-y, w-1-x
			case 8:
				dx, dy = y, w-1-x
			}
			dst.Set(dx, dy, img.At(b.Min.X+x, b.Min.Y+y))
		}
	}
	return dst
}

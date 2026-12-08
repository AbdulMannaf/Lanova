// Package thumbs makes small JPEG previews of files for the web interface.
//
// Images are decoded in pure Go; other types use the operating system's
// thumbnailer (Windows Shell) or ffmpeg when it is installed. Results are kept
// in a size-capped disk cache, generation is limited to a few at a time, and
// concurrent requests for the same thumbnail share one generation.
package thumbs

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// ErrNoPreview means no thumbnail can be made for the file.
var ErrNoPreview = errors.New("no preview")

const (
	MinSize     = 64
	MaxSize     = 1024
	DefaultSize = 320

	jpegQuality    = 80
	maxPixels      = 100_000_000 // larger images are not decoded
	passthroughMax = 64 << 10    // small images are served as they are
	genTimeout     = 30 * time.Second
	cleanEvery     = 10 * time.Minute
)

// ClampSize limits a requested edge length to MinSize..MaxSize (0 = DefaultSize).
func ClampSize(n int) int {
	switch {
	case n <= 0:
		return DefaultSize
	case n < MinSize:
		return MinSize
	case n > MaxSize:
		return MaxSize
	}
	return n
}

// Result is a thumbnail ready to send.
type Result struct {
	Data        []byte
	ContentType string
}

// Generator makes and caches thumbnails. The zero value is not usable; call New.
type Generator struct {
	dir      string // "" = no disk cache
	maxBytes int64
	sem      chan struct{}

	mu       sync.Mutex
	inflight map[string]*call

	writes    atomic.Int64
	cleaning  atomic.Bool
	lastClean atomic.Int64
}

type call struct {
	done   chan struct{}
	res    Result
	err    error
	refs   int
	cancel context.CancelFunc
}

// New returns a generator caching up to maxBytes in dir ("" disables the disk cache).
func New(dir string, maxBytes int64) *Generator {
	n := runtime.NumCPU()
	if n > 4 {
		n = 4
	}
	if n < 1 {
		n = 1
	}
	g := &Generator{dir: dir, maxBytes: maxBytes, sem: make(chan struct{}, n), inflight: map[string]*call{}}
	if dir != "" {
		_ = os.MkdirAll(dir, 0o700)
	}
	g.lastClean.Store(time.Now().UnixNano())
	return g
}

// Key identifies a thumbnail of the file at path with the given stat data and edge.
func Key(path string, mod time.Time, fileSize int64, edge int) string {
	h := sha256.Sum256([]byte(fmt.Sprintf("%s\x00%d\x00%d\x00%d", path, mod.UnixNano(), fileSize, edge)))
	return hex.EncodeToString(h[:])
}

// Get returns a thumbnail of the regular file at path with its longest edge at most edge pixels.
// name is the file's display name, whose extension selects the decoder (trashed files are
// stored without one). It returns ErrNoPreview when none can be made, or ctx.Err() when ctx ends first.
func (g *Generator) Get(ctx context.Context, path, name string, info os.FileInfo, edge int) (Result, error) {
	edge = ClampSize(edge)
	key := Key(path, info.ModTime(), info.Size(), edge)
	if res, ok := g.readCache(key); ok {
		return res, nil
	}

	g.mu.Lock()
	c := g.inflight[key]
	if c == nil {
		genCtx, cancel := context.WithTimeout(context.Background(), genTimeout)
		c = &call{done: make(chan struct{}), cancel: cancel}
		g.inflight[key] = c
		go g.run(genCtx, c, key, path, strings.ToLower(filepath.Ext(name)), info, edge)
	}
	c.refs++
	g.mu.Unlock()

	select {
	case <-c.done:
		return c.res, c.err
	case <-ctx.Done():
		g.mu.Lock()
		c.refs--
		if c.refs == 0 {
			c.cancel() // nobody waits any more
		}
		g.mu.Unlock()
		return Result{}, ctx.Err()
	}
}

func (g *Generator) run(ctx context.Context, c *call, key, path, ext string, info os.FileInfo, edge int) {
	defer func() {
		if p := recover(); p != nil {
			slog.Warn("thumbnail generation panicked", "err", p)
			c.err = ErrNoPreview
		}
		g.mu.Lock()
		delete(g.inflight, key)
		g.mu.Unlock()
		c.cancel()
		close(c.done)
	}()
	select {
	case g.sem <- struct{}{}:
	case <-ctx.Done():
		c.err = ctx.Err()
		return
	}
	defer func() { <-g.sem }()
	c.res, c.err = generate(ctx, path, ext, info, edge)
	if c.err == nil {
		g.writeCache(key, c.res)
	}
}

// generate tries every way of making a thumbnail, cheapest first.
func generate(ctx context.Context, path, ext string, info os.FileInfo, edge int) (Result, error) {
	if isImage(ext) {
		if res, ok := passthrough(path, info, ext, edge); ok {
			return res, nil
		}
		img, orient, err := decodeImage(path, ext)
		if err == nil {
			return encodeOriented(img, edge, orient)
		}
		if errors.Is(err, errTooLarge) {
			return Result{}, ErrNoPreview
		}
	}
	if ctx.Err() != nil {
		return Result{}, ctx.Err()
	}
	if img, err := osThumbnail(ctx, path, edge); err == nil && img != nil {
		return encode(img, edge)
	}
	if ctx.Err() != nil {
		return Result{}, ctx.Err()
	}
	if img, err := ffmpegThumbnail(ctx, path, ext, edge); err == nil && img != nil {
		return encode(img, edge)
	}
	if ctx.Err() != nil {
		return Result{}, ctx.Err()
	}
	return Result{}, ErrNoPreview
}

func encode(img image.Image, edge int) (Result, error) { return encodeOriented(img, edge, 1) }

func encodeOriented(img image.Image, edge, orient int) (Result, error) {
	out := orientImage(resize(img, edge), orient)
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, out, &jpeg.Options{Quality: jpegQuality}); err != nil {
		return Result{}, ErrNoPreview
	}
	return Result{Data: buf.Bytes(), ContentType: "image/jpeg"}, nil
}

// ---- disk cache ----

func (g *Generator) cachePath(key string) string {
	return filepath.Join(g.dir, key[:2], key+".bin")
}

// Cache entries start with the content type and a newline.
func (g *Generator) readCache(key string) (Result, bool) {
	if g.dir == "" {
		return Result{}, false
	}
	p := g.cachePath(key)
	b, err := os.ReadFile(p)
	if err != nil {
		return Result{}, false
	}
	ct, data, ok := bytes.Cut(b, []byte{'\n'})
	if !ok || !bytes.HasPrefix(ct, []byte("image/")) {
		_ = os.Remove(p)
		return Result{}, false
	}
	now := time.Now()
	_ = os.Chtimes(p, now, now) // keep recently used entries during cleanup
	return Result{Data: data, ContentType: string(ct)}, true
}

func (g *Generator) writeCache(key string, res Result) {
	if g.dir == "" {
		return
	}
	p := g.cachePath(key)
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		return
	}
	tmp, err := os.CreateTemp(filepath.Dir(p), ".tmp-*")
	if err != nil {
		return
	}
	_, err = tmp.Write(append([]byte(res.ContentType+"\n"), res.Data...))
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err != nil || os.Rename(tmp.Name(), p) != nil {
		_ = os.Remove(tmp.Name())
		return
	}
	g.maybeClean()
}

// maybeClean runs a cleanup in the background at most every cleanEvery, or after many writes.
func (g *Generator) maybeClean() {
	n := g.writes.Add(1)
	due := time.Since(time.Unix(0, g.lastClean.Load())) > cleanEvery || n%500 == 0
	if !due || !g.cleaning.CompareAndSwap(false, true) {
		return
	}
	go func() {
		defer g.cleaning.Store(false)
		g.lastClean.Store(time.Now().UnixNano())
		g.Clean()
	}()
}

// Clean removes the least recently used entries until the cache is below 80% of its cap.
func (g *Generator) Clean() {
	if g.dir == "" || g.maxBytes <= 0 {
		return
	}
	type ent struct {
		p    string
		size int64
		mod  time.Time
	}
	var all []ent
	var total int64
	_ = filepath.WalkDir(g.dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return nil
		}
		if strings.HasPrefix(d.Name(), ".tmp-") && time.Since(info.ModTime()) > time.Hour {
			_ = os.Remove(p)
			return nil
		}
		all = append(all, ent{p, info.Size(), info.ModTime()})
		total += info.Size()
		return nil
	})
	if total <= g.maxBytes {
		return
	}
	sort.Slice(all, func(i, j int) bool { return all[i].mod.Before(all[j].mod) })
	target := g.maxBytes * 8 / 10
	for _, e := range all {
		if total <= target {
			break
		}
		if os.Remove(e.p) == nil {
			total -= e.size
		}
	}
}

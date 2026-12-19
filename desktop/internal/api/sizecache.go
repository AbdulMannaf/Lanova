package api

import (
	"sync"
	"time"

	"lanova/desktop/internal/files"
)

// Saved size maps (docs/API.md "Folder sizes"): a finished measurement is kept in memory so
// opening the folder again shows it at once. Entries expire after sizeCacheTTL, at most
// sizeCacheMax are kept (oldest dropped first), and every change made through the API clears
// them all; changes made outside Lanova are caught by the client measuring again in the background.
const (
	sizeCacheTTL = 24 * time.Hour
	sizeCacheMax = 50
)

type sizeCacheEntry struct {
	sizes files.FolderSizes
	at    time.Time
}

type sizeCache struct {
	mu sync.Mutex
	m  map[string]sizeCacheEntry
}

func newSizeCache() *sizeCache { return &sizeCache{m: map[string]sizeCacheEntry{}} }

func (c *sizeCache) get(dir string) (files.FolderSizes, time.Time, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	e, ok := c.m[dir]
	if !ok || time.Since(e.at) > sizeCacheTTL {
		delete(c.m, dir)
		return files.FolderSizes{}, time.Time{}, false
	}
	return e.sizes, e.at, true
}

func (c *sizeCache) put(dir string, s files.FolderSizes, at time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.m[dir] = sizeCacheEntry{sizes: s, at: at}
	for len(c.m) > sizeCacheMax {
		oldest := ""
		for k, e := range c.m {
			if oldest == "" || e.at.Before(c.m[oldest].at) {
				oldest = k
			}
		}
		delete(c.m, oldest)
	}
}

func (c *sizeCache) clear() {
	c.mu.Lock()
	c.m = map[string]sizeCacheEntry{}
	c.mu.Unlock()
}

// sizesJSON adds when the folder was measured and whether this is a saved measurement.
func sizesJSON(s files.FolderSizes, at time.Time, cached bool) any {
	return struct {
		files.FolderSizes
		MeasuredAt string `json:"measuredAt"`
		Cached     bool   `json:"cached"`
	}{s, at.UTC().Format(time.RFC3339), cached}
}

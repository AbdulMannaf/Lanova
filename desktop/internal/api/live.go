package api

import (
	"encoding/json"
	"hash/fnv"
	"os"
	"sort"
	"strconv"
	"sync"
	"time"

	"lanova/desktop/internal/fsx"
)

// Live change notifications on the event stream (docs/API.md "Live server events"):
//
//   - `files`   {"folderIds":[…]}: the direct contents of these folders changed,
//     through the API or outside Lanova. Only folders a client listed in the last
//     watchTTL are watched (at most maxWatched), by polling a cheap signature, so
//     the cost does not depend on the size of the volumes.
//   - `storage` {"change":"mounted"|"ejected","volumeId","name"}: a volume appeared
//     or disappeared (USB drive, SD card, network drive).
//
// Polling works the same on every OS and filesystem (including network drives,
// where native change notifications are unreliable) and needs no dependency.

const (
	pollEvery  = 3 * time.Second
	watchTTL   = 10 * time.Minute
	maxWatched = 256
	// Folders with more entries are compared by names only (no per-entry stat).
	statLimit = 2000
)

type liveMsg struct {
	event string
	data  string
	// paths limits a `files` message to subscribers that may see them; nil = everyone.
	paths []string
	// volume limits a `storage` message to subscribers with a location on it; "" = everyone.
	volume string
}

type subscriber struct {
	ch chan liveMsg
	sb *fsx.Sandbox
}

type watchEntry struct {
	sig      uint64
	lastSeen time.Time
}

type live struct {
	mu      sync.Mutex
	subs    map[*subscriber]struct{}
	watched map[string]*watchEntry
	volumes map[string]fsx.Volume
	started bool
}

func newLive() *live {
	return &live{subs: map[*subscriber]struct{}{}, watched: map[string]*watchEntry{}}
}

func (l *live) subscribe(sb *fsx.Sandbox) *subscriber {
	s := &subscriber{ch: make(chan liveMsg, 32), sb: sb}
	l.mu.Lock()
	l.subs[s] = struct{}{}
	if !l.started {
		l.started = true
		go l.loop()
	}
	l.mu.Unlock()
	return s
}

func (l *live) unsubscribe(s *subscriber) {
	l.mu.Lock()
	delete(l.subs, s)
	l.mu.Unlock()
}

// watch marks a folder as open in some client (called when it is listed).
func (l *live) watch(path string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if e, ok := l.watched[path]; ok {
		e.lastSeen = time.Now()
		return
	}
	if len(l.watched) >= maxWatched {
		oldest, at := "", time.Now()
		for p, e := range l.watched {
			if e.lastSeen.Before(at) {
				oldest, at = p, e.lastSeen
			}
		}
		delete(l.watched, oldest)
	}
	l.watched[path] = &watchEntry{sig: folderSignature(path), lastSeen: time.Now()}
}

func (l *live) broadcast(m liveMsg) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for s := range l.subs {
		if m.volume != "" && !canOpenVolume(s.sb, m.volume) {
			continue
		}
		msg := m
		if m.paths != nil {
			ids := []string{}
			for _, p := range m.paths {
				if s.sb != nil && s.sb.Check(p) == nil {
					ids = append(ids, fsx.EncodeID(p))
				}
			}
			if len(ids) == 0 {
				continue
			}
			b, _ := json.Marshal(map[string]any{"folderIds": ids})
			msg = liveMsg{event: m.event, data: string(b)}
		}
		select {
		case s.ch <- msg:
		default: // slow client: drop; it refetches on its next action anyway
		}
	}
}

func (l *live) loop() {
	t := time.NewTicker(pollEvery)
	defer t.Stop()
	for range t.C {
		l.mu.Lock()
		idle := len(l.subs) == 0
		l.mu.Unlock()
		if idle {
			continue // nobody listening: no disk access
		}
		l.pollFolders()
		l.pollVolumes()
	}
}

func (l *live) pollFolders() {
	l.mu.Lock()
	paths := make([]string, 0, len(l.watched))
	for p, e := range l.watched {
		if time.Since(e.lastSeen) > watchTTL {
			delete(l.watched, p)
			continue
		}
		paths = append(paths, p)
	}
	l.mu.Unlock()

	var changed []string
	for _, p := range paths {
		sig := folderSignature(p)
		l.mu.Lock()
		if e, ok := l.watched[p]; ok && e.sig != sig {
			e.sig = sig
			changed = append(changed, p)
		}
		l.mu.Unlock()
	}
	if len(changed) > 0 {
		sort.Strings(changed)
		l.broadcast(liveMsg{event: "files", paths: changed})
	}
}

func (l *live) pollVolumes() {
	now := map[string]fsx.Volume{}
	for _, v := range fsx.Volumes() {
		now[v.MountPath] = v
	}
	l.mu.Lock()
	prev := l.volumes
	l.volumes = now
	l.mu.Unlock()
	if prev == nil {
		return // first scan: baseline only
	}
	emit := func(change string, v fsx.Volume) {
		name := v.Label
		if name == "" {
			name = v.MountPath
		}
		// Same id as the volume in GET /storage.
		b, _ := json.Marshal(map[string]string{"change": change, "volumeId": "v" + fsx.EncodeID(v.MountPath), "name": name})
		l.broadcast(liveMsg{event: "storage", data: string(b), volume: v.MountPath})
	}
	for p, v := range now {
		if _, ok := prev[p]; !ok {
			emit("mounted", v)
		}
	}
	for p, v := range prev {
		if _, ok := now[p]; !ok {
			emit("ejected", v)
		}
	}
}

// folderSignature hashes the names (and, for normal-sized folders, sizes and
// modification times) of a folder's direct entries. 0 = unreadable or gone.
func folderSignature(path string) uint64 {
	entries, err := os.ReadDir(path)
	if err != nil {
		return 0
	}
	h := fnv.New64a()
	withStat := len(entries) <= statLimit
	for _, e := range entries {
		_, _ = h.Write([]byte(e.Name()))
		_, _ = h.Write([]byte{0})
		if withStat {
			if info, err := e.Info(); err == nil {
				_, _ = h.Write([]byte(strconv.FormatInt(info.Size(), 36) + ":" + strconv.FormatInt(info.ModTime().UnixNano(), 36)))
			}
		}
	}
	return h.Sum64() | 1
}

// canOpenVolume: the user has a location on that volume (all drives, or a folder on it).
func canOpenVolume(sb *fsx.Sandbox, mount string) bool {
	if sb == nil {
		return false
	}
	if sb.Check(mount) == nil {
		return true
	}
	vol := []fsx.Volume{{MountPath: mount}}
	for _, r := range sb.Roots() {
		if v, ok := fsx.VolumeFor(r, vol); ok && v.MountPath == mount {
			return true
		}
	}
	return false
}

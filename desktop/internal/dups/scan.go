package dups

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"lanova/desktop/internal/files"
	"lanova/desktop/internal/fsx"
)

// Limits of one scan; variables so tests can lower them.
type Limits struct{ Files, Images, Groups, Empty, Large int }

var DefaultLimits = Limits{Files: 500_000, Images: 20_000, Groups: 2_000, Empty: 10_000, Large: 10_000}

const (
	headBytes   = 64 << 10
	keepPerUser = 10
	keepFor     = 24 * time.Hour
	maxRunning  = 2
)

var (
	ErrNotFound = errors.New("duplicate scan not found")
	ErrState    = errors.New("this scan cannot do that now")
)

// Scan is the DuplicateScan of docs/API.md.
type Scan struct {
	ID               string   `json:"id"`
	FolderIDs        []string `json:"folderIds"`
	FolderNames      []string `json:"folderNames"`
	FolderID         string   `json:"folderId"` // first of FolderIDs, for older clients
	FolderName       string   `json:"folderName"`
	Mode             string   `json:"mode"`
	Empty            []string `json:"empty"`   // what an empty scan looks for; nil for other modes
	MinSize          *int64   `json:"minSize"` // smallest size a large scan lists; nil for other modes
	Status           string   `json:"status"`
	Phase            string   `json:"phase"`
	Processed        int      `json:"processed"`
	Total            int      `json:"total"`
	FilesFound       int      `json:"filesFound"`
	Skipped          int      `json:"skipped"`
	GroupCount       int      `json:"groupCount"`
	DuplicateCount   int      `json:"duplicateCount"`
	ReclaimableBytes int64    `json:"reclaimableBytes"`
	Truncated        bool     `json:"truncated"`
	StartedAt        string   `json:"startedAt"`
	FinishedAt       *string  `json:"finishedAt"`
	Error            *string  `json:"error"`
}

// Entry is one file of a result group.
type Entry struct {
	Path          string
	Size          int64
	ModTime       time.Time
	Similarity    int
	Width, Height int  // 0 for exact scans
	ExactSet      int  // 0 = no identical twin in the group
	Dir           bool // an empty folder (empty scans)
	fp            fingerprint
}

// Rematch compares what is left of a visual group with its new first item and
// drops items that no longer match it. Exact groups are returned unchanged.
func Rematch(it []Entry) []Entry {
	if len(it) == 0 || it[0].Width == 0 {
		return it
	}
	first := it[0].fp
	var out []Entry
	for _, e := range it {
		if first.matches(e.fp) {
			e.Similarity = first.similarity(e.fp)
			out = append(out, e)
		}
	}
	return out
}

type Group struct {
	ID    string
	Exact bool
	Kind  string // set by empty and large scans: "emptyFile", "emptyFolder" or "largeFile"
	Items []Entry
}

type file struct {
	path string
	size int64
	mod  time.Time
}

type job struct {
	mu       sync.Mutex
	resumed  *sync.Cond
	user     int64
	info     Scan
	paused   bool
	slots    chan struct{}
	holds    bool // has a worker slot
	finished time.Time
	groups   []Group
	ctx      context.Context
	cancel   context.CancelFunc
	lim      Limits
}

// Manager runs the scans of all users. They live in memory only.
type Manager struct {
	mu     sync.Mutex
	jobs   []*job // oldest first
	slots  chan struct{}
	Limits Limits
}

func NewManager() *Manager {
	return &Manager{slots: make(chan struct{}, maxRunning), Limits: DefaultLimits}
}

func now() string { return time.Now().UTC().Format(time.RFC3339) }

func (j *job) snapshot() Scan {
	j.mu.Lock()
	defer j.mu.Unlock()
	return j.info
}

// Roots removes chosen folders that lie inside another chosen folder, so that
// nothing is listed twice.
func Roots(paths []string) []string {
	var out []string
	for _, p := range paths {
		nested := false
		for _, q := range paths {
			if p != q && isWithin(q, p) {
				nested = true
			}
		}
		if !nested && !slices.Contains(out, p) {
			out = append(out, p)
		}
	}
	return out
}

func isWithin(parent, p string) bool {
	rel, err := filepath.Rel(parent, p)
	return err == nil && rel != "." && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !filepath.IsAbs(rel)
}

func active(status string) bool {
	return status == "queued" || status == "running" || status == "paused"
}

// Start queues a scan of roots for a user. ids and names describe the chosen
// folders; empty lists what an "empty" scan looks for (nil for other modes) and
// minSize is the smallest size a "large" scan lists (ignored for other modes).
func (m *Manager) Start(user int64, ids, names []string, mode string, empty []string, minSize int64, sb *fsx.Sandbox, roots []string) Scan {
	id := make([]byte, 12)
	_, _ = rand.Read(id)
	ctx, cancel := context.WithCancel(context.Background())
	j := &job{user: user, ctx: ctx, cancel: cancel, lim: m.Limits, slots: m.slots, info: Scan{ID: hex.EncodeToString(id), FolderIDs: ids, FolderNames: names, FolderID: ids[0], FolderName: names[0], Mode: mode, Empty: empty, MinSize: minSizeOf(mode, minSize), Status: "queued", Phase: "listing", StartedAt: now()}}
	j.resumed = sync.NewCond(&j.mu)
	m.mu.Lock()
	m.jobs = append(m.jobs, j)
	m.prune(user)
	m.mu.Unlock()
	go m.run(j, sb, roots)
	return j.snapshot()
}

// prune drops old finished scans (m.mu held).
func (m *Manager) prune(user int64) {
	count := 0
	for i := len(m.jobs) - 1; i >= 0; i-- {
		j := m.jobs[i]
		j.mu.Lock()
		done, at := !active(j.info.Status), j.finished
		j.mu.Unlock()
		if j.user == user {
			count++
		}
		if done && (time.Since(at) > keepFor || (j.user == user && count > keepPerUser)) {
			m.jobs = slices.Delete(m.jobs, i, i+1)
		}
	}
}

func (m *Manager) find(user int64, id string) (*job, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, j := range m.jobs {
		if j.user == user && j.info.ID == id {
			return j, nil
		}
	}
	return nil, ErrNotFound
}

func (m *Manager) List(user int64) []Scan {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.prune(user)
	out := []Scan{}
	for i := len(m.jobs) - 1; i >= 0; i-- {
		if m.jobs[i].user == user {
			out = append(out, m.jobs[i].snapshot())
		}
	}
	return out
}

func (m *Manager) Get(user int64, id string) (Scan, []Group, error) {
	j, err := m.find(user, id)
	if err != nil {
		return Scan{}, nil, err
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	return j.info, j.groups, nil
}

// Control pauses, resumes or cancels a scan.
func (m *Manager) Control(user int64, id, action string) (Scan, error) {
	j, err := m.find(user, id)
	if err != nil {
		return Scan{}, err
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	switch st := j.info.Status; {
	case action == "pause" && (st == "running" || st == "queued"):
		j.paused, j.info.Status = true, "paused"
	case action == "resume" && st == "paused":
		j.paused, j.info.Status = false, "queued"
		if j.holds { // resumed before it noticed the pause
			j.info.Status = "running"
		}
		j.resumed.Broadcast()
	case action == "cancel" && active(st):
		j.end("cancelled")
	default:
		return j.info, ErrState
	}
	return j.info, nil
}

// end marks the job finished (j.mu held).
func (j *job) end(status string) {
	j.info.Status, j.paused, j.finished = status, false, time.Now()
	t := now()
	j.info.FinishedAt = &t
	j.cancel()
	j.resumed.Broadcast()
}

func (m *Manager) Delete(user int64, id string) error {
	j, err := m.find(user, id)
	if err != nil {
		return err
	}
	j.mu.Lock()
	if active(j.info.Status) {
		j.end("cancelled")
	}
	j.mu.Unlock()
	m.mu.Lock()
	m.jobs = slices.DeleteFunc(m.jobs, func(x *job) bool { return x == j })
	m.mu.Unlock()
	return nil
}

// Shutdown cancels every active scan (the web server is stopping).
func (m *Manager) Shutdown() {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, j := range m.jobs {
		j.mu.Lock()
		if active(j.info.Status) {
			j.end("cancelled")
		}
		j.mu.Unlock()
	}
}

// checkpoint blocks while paused and reports cancellation. A paused scan gives
// its worker slot back, so it never holds up the scans of other users. Only the
// scan's own goroutine calls it.
func (j *job) checkpoint() error {
	for {
		j.mu.Lock()
		if !j.paused || j.ctx.Err() != nil {
			j.mu.Unlock()
			return j.ctx.Err()
		}
		j.mu.Unlock()
		j.release()
		j.mu.Lock()
		for j.paused && j.ctx.Err() == nil {
			j.resumed.Wait()
		}
		j.mu.Unlock()
		if err := j.acquire(); err != nil {
			return err
		}
	}
}

// acquire waits for a worker slot.
func (j *job) acquire() error {
	select {
	case j.slots <- struct{}{}:
	case <-j.ctx.Done():
		return j.ctx.Err()
	}
	j.mu.Lock()
	j.holds = true
	if j.info.Status == "queued" {
		j.info.Status = "running"
	}
	j.mu.Unlock()
	return nil
}

func (j *job) release() {
	j.mu.Lock()
	had := j.holds
	j.holds = false
	if had && j.info.Status == "running" {
		j.info.Status = "queued" // resumed in this very moment
	}
	j.mu.Unlock()
	if had {
		<-j.slots
	}
}

func (j *job) update(fn func(s *Scan)) {
	j.mu.Lock()
	fn(&j.info)
	j.mu.Unlock()
}

func (j *job) step(skipped bool) {
	j.update(func(s *Scan) {
		s.Processed++
		if skipped {
			s.Skipped++
		}
	})
}

func (j *job) phase(name string, total int) {
	j.update(func(s *Scan) { s.Phase, s.Processed, s.Total = name, 0, total })
}

func (m *Manager) run(j *job, sb *fsx.Sandbox, roots []string) {
	if j.acquire() != nil {
		return
	}
	defer j.release()
	defer func() {
		if r := recover(); r != nil {
			slog.Error("duplicate scan crashed", "err", r)
			msg := "The scan failed unexpectedly."
			j.mu.Lock()
			j.info.Error = &msg
			j.end("error")
			j.mu.Unlock()
		}
	}()

	groups, err := j.scan(sb, roots)
	j.mu.Lock()
	defer j.mu.Unlock()
	if !active(j.info.Status) {
		return // cancelled meanwhile
	}
	if err != nil {
		msg := files.Describe(err)
		j.info.Error = &msg
		j.end("error")
		return
	}
	if j.info.Mode == "large" {
		for i := range groups {
			groups[i].ID = "large"
			j.info.DuplicateCount += len(groups[i].Items)
			for _, e := range groups[i].Items {
				j.info.ReclaimableBytes += e.Size
			}
		}
		j.groups, j.info.GroupCount = groups, len(groups)
		j.end("done")
		return
	}
	if j.info.Mode == "empty" {
		for i := range groups {
			groups[i].ID = "g" + hex.EncodeToString([]byte{0, 0, byte(i)})
			j.info.DuplicateCount += len(groups[i].Items)
		}
		j.groups, j.info.GroupCount = groups, len(groups)
		j.end("done")
		return
	}
	sort.SliceStable(groups, func(a, b int) bool { return reclaimable(groups[a].Items) > reclaimable(groups[b].Items) })
	if len(groups) > j.lim.Groups {
		groups, j.info.Truncated = groups[:j.lim.Groups], true
	}
	for i := range groups {
		groups[i].ID = "g" + hex.EncodeToString([]byte{byte(i >> 16), byte(i >> 8), byte(i)})
	}
	j.groups = groups
	j.info.GroupCount, j.info.DuplicateCount, j.info.ReclaimableBytes = Totals(groups)
	j.end("done")
}

// Totals counts groups, the files beyond the first of each group, and their size.
func Totals(gs []Group) (groups, duplicates int, bytes int64) {
	for _, g := range gs {
		duplicates += len(g.Items) - 1
		bytes += reclaimable(g.Items)
	}
	return len(gs), duplicates, bytes
}

// reclaimable is the space freed by keeping only the first (best) item.
func reclaimable(it []Entry) (n int64) {
	for _, e := range it[1:] {
		n += e.Size
	}
	return n
}

func (j *job) scan(sb *fsx.Sandbox, roots []string) ([]Group, error) {
	if j.info.Mode == "empty" {
		return j.empty(roots)
	}
	if j.info.Mode == "large" {
		return j.large(sb, roots)
	}
	list, err := j.list(sb, roots)
	if err != nil {
		return nil, err
	}
	if j.info.Mode == "visual" {
		return j.visual(list)
	}
	return j.exact(list)
}

// list walks the roots. Links, junctions, hidden entries, Lanova's trash,
// protected trees, empty files and cloud placeholders are skipped.
func (j *job) list(sb *fsx.Sandbox, roots []string) ([]file, error) {
	var out []file
	seen := diskSet{} // large scans: two hard links to one file count once
	isRoot := map[string]bool{}
	for _, r := range roots {
		isRoot[filepath.Clean(r)] = true
	}
	for _, root := range roots {
		err := filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
			if cerr := j.checkpoint(); cerr != nil {
				return cerr
			}
			if err != nil {
				j.update(func(s *Scan) { s.Skipped++ })
				if d != nil && d.IsDir() {
					return fs.SkipDir
				}
				return nil
			}
			if d.IsDir() {
				if p == root {
					return nil
				}
				// Another root inside this one is walked on its own.
				if isRoot[p] || d.Name() == files.TrashDirName || strings.HasPrefix(d.Name(), ".") || fsx.Protection(p) == fsx.ProtectTree {
					return fs.SkipDir
				}
				if info, err := d.Info(); err != nil || fsx.Hidden(d.Name(), info) {
					return fs.SkipDir
				}
				return nil
			}
			if !d.Type().IsRegular() || strings.HasPrefix(d.Name(), ".") {
				return nil
			}
			if j.info.Mode == "visual" && !imageExts[strings.ToLower(files.Extension(d.Name()))] {
				return nil
			}
			info, err := d.Info()
			if err != nil || info.Size() == 0 || fsx.Hidden(d.Name(), info) {
				return nil
			}
			if cloudOnly(info) { // reading it would download it
				j.update(func(s *Scan) { s.Skipped++ })
				return nil
			}
			if j.info.Mode == "large" {
				j.update(func(s *Scan) { s.Processed++; s.FilesFound++ })
				if info.Size() >= *j.info.MinSize && !seen.dup(p) {
					out = j.keepLargest(append(out, file{p, info.Size(), info.ModTime()}))
				}
				return nil
			}
			limit := j.lim.Files
			if j.info.Mode == "visual" {
				limit = j.lim.Images
			}
			if len(out) >= limit {
				j.update(func(s *Scan) { s.Truncated = true })
				return fs.SkipAll
			}
			out = append(out, file{p, info.Size(), info.ModTime()})
			j.update(func(s *Scan) { s.Processed++; s.FilesFound++ })
			return nil
		})
		if err != nil {
			return nil, err
		}
	}
	return out, nil
}

// hash reads up to limit bytes (0 = all), pausing and stopping between blocks.
func (j *job) hash(path string, limit int64) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	var r io.Reader = f
	if limit > 0 {
		r = io.LimitReader(f, limit)
	}
	h := sha256.New()
	buf := make([]byte, 1<<20)
	for {
		if err := j.checkpoint(); err != nil {
			return "", err
		}
		n, err := r.Read(buf)
		h.Write(buf[:n])
		if err == io.EOF {
			return string(h.Sum(nil)), nil
		}
		if err != nil {
			return "", err
		}
	}
}

// identical splits files of equal size into byte-identical sets.
func (j *job) identical(same []file, onFile func(skipped bool)) ([][]file, error) {
	split := func(in []file, limit int64, final bool) ([][]file, error) {
		by := map[string][]file{}
		var order []string
		for _, f := range in {
			k, err := j.hash(f.path, limit)
			if j.ctx.Err() != nil {
				return nil, j.ctx.Err()
			}
			if final || err != nil {
				onFile(err != nil)
			}
			if err != nil {
				continue
			}
			if by[k] == nil {
				order = append(order, k)
			}
			by[k] = append(by[k], f)
		}
		var out [][]file
		for _, k := range order {
			if len(by[k]) > 1 {
				out = append(out, by[k])
			} else if !final {
				onFile(false)
			}
		}
		return out, nil
	}
	small := same[0].size <= headBytes
	sets, err := split(same, headBytes, small)
	if err != nil {
		return nil, err
	}
	if !small {
		var full [][]file
		for _, s := range sets {
			x, err := split(s, 0, true)
			if err != nil {
				return nil, err
			}
			full = append(full, x...)
		}
		sets = full
	}
	// Hard links are one file on disk: deleting one frees nothing.
	var out [][]file
	for _, s := range sets {
		seen := map[string]bool{}
		var uniq []file
		for _, f := range s {
			k := diskKey(f.path)
			if k != "" && seen[k] {
				continue
			}
			seen[k] = true
			uniq = append(uniq, f)
		}
		if len(uniq) > 1 {
			out = append(out, uniq)
		}
	}
	return out, nil
}

func bySize(list []file) [][]file {
	m := map[int64][]file{}
	for _, f := range list {
		m[f.size] = append(m[f.size], f)
	}
	var out [][]file
	for _, g := range m {
		if len(g) > 1 {
			out = append(out, g)
		}
	}
	return out
}

func (j *job) exact(list []file) ([]Group, error) {
	cand := bySize(list)
	total := 0
	for _, g := range cand {
		total += len(g)
	}
	j.phase("hashing", total)
	var groups []Group
	for _, g := range cand {
		sets, err := j.identical(g, j.step)
		if err != nil {
			return nil, err
		}
		for _, s := range sets {
			sort.SliceStable(s, func(a, b int) bool {
				if !s[a].mod.Equal(s[b].mod) {
					return s[a].mod.Before(s[b].mod)
				}
				return s[a].path < s[b].path
			})
			gr := Group{Exact: true}
			for _, f := range s {
				gr.Items = append(gr.Items, Entry{Path: f.path, Size: f.size, ModTime: f.mod, Similarity: 100, ExactSet: 1})
			}
			groups = append(groups, gr)
		}
	}
	return groups, nil
}

type picture struct {
	file
	fp fingerprint
}

func (j *job) visual(list []file) ([]Group, error) {
	j.phase("hashing", len(list))
	pics := make([]*picture, len(list))
	next := make(chan int)
	var wg sync.WaitGroup
	for range min(4, runtime.NumCPU()) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range next {
				fp, err := fingerprintFile(list[i].path)
				if err == nil {
					pics[i] = &picture{list[i], fp}
				}
				j.step(err != nil && !errors.Is(err, errNotComparable))
			}
		}()
	}
	var stop error
	for i := range list {
		if stop = j.checkpoint(); stop != nil {
			break
		}
		next <- i
	}
	close(next)
	wg.Wait()
	if stop != nil {
		return nil, stop
	}
	pics = slices.DeleteFunc(pics, func(p *picture) bool { return p == nil })
	// Best first, so every group is compared with its best version.
	sort.SliceStable(pics, func(a, b int) bool {
		pa, pb := pics[a].fp.width*pics[a].fp.hgt, pics[b].fp.width*pics[b].fp.hgt
		if pa != pb {
			return pa > pb
		}
		if pics[a].size != pics[b].size {
			return pics[a].size > pics[b].size
		}
		return pics[a].path < pics[b].path
	})
	j.phase("comparing", len(pics))
	used := make([]bool, len(pics))
	var groups []Group
	for i, p := range pics {
		if err := j.checkpoint(); err != nil {
			return nil, err
		}
		j.step(false)
		if used[i] {
			continue
		}
		members := []*picture{p}
		for k := i + 1; k < len(pics); k++ {
			if !used[k] && p.fp.matches(pics[k].fp) {
				used[k] = true
				members = append(members, pics[k])
			}
		}
		if len(members) < 2 {
			continue
		}
		g, err := j.visualGroup(members)
		if err != nil {
			return nil, err
		}
		if len(g.Items) > 1 {
			groups = append(groups, g)
		}
	}
	return groups, nil
}

// visualGroup marks which members are byte-identical and drops hard links.
func (j *job) visualGroup(members []*picture) (Group, error) {
	seen := map[string]bool{}
	members = slices.DeleteFunc(members, func(p *picture) bool {
		k := diskKey(p.path)
		dup := k != "" && seen[k]
		seen[k] = true
		return dup
	})
	plain := make([]file, len(members))
	for i, m := range members {
		plain[i] = m.file
	}
	set := map[string]int{}
	n := 0
	for _, g := range bySize(plain) {
		sets, err := j.identical(g, func(bool) {})
		if err != nil {
			return Group{}, err
		}
		for _, s := range sets {
			n++
			for _, f := range s {
				set[f.path] = n
			}
		}
	}
	g := Group{}
	for _, m := range members {
		g.Items = append(g.Items, Entry{Path: m.path, Size: m.size, ModTime: m.mod, Similarity: members[0].fp.similarity(m.fp), Width: m.fp.width, Height: m.fp.hgt, ExactSet: set[m.path], fp: m.fp})
	}
	g.Exact = AllIdentical(g.Items)
	return g, nil
}

// AllIdentical reports whether every item is byte-identical to the others.
func AllIdentical(it []Entry) bool {
	for _, e := range it {
		if e.ExactSet == 0 || e.ExactSet != it[0].ExactSet {
			return false
		}
	}
	return len(it) > 0
}

package api

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"lanova/desktop/internal/fsx"
)

func recv(t *testing.T, s *subscriber) (liveMsg, bool) {
	t.Helper()
	select {
	case m := <-s.ch:
		return m, true
	case <-time.After(200 * time.Millisecond):
		return liveMsg{}, false
	}
}

func TestLiveFolderChangesReachOnlyAllowedSubscribers(t *testing.T) {
	root := t.TempDir()
	a := filepath.Join(root, "a")
	b := filepath.Join(root, "b")
	for _, d := range []string{a, b} {
		if err := os.Mkdir(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	l := newLive()
	l.started = true // drive polling by hand
	onlyA := l.subscribe(fsx.NewSandbox(false, []string{a}))
	onlyB := l.subscribe(fsx.NewSandbox(false, []string{b}))

	l.watch(a)
	l.pollFolders()
	if _, ok := recv(t, onlyA); ok {
		t.Fatal("event without a change")
	}

	if err := os.WriteFile(filepath.Join(a, "new.txt"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	l.pollFolders()
	m, ok := recv(t, onlyA)
	if !ok || m.event != "files" {
		t.Fatalf("expected files event, got %+v %v", m, ok)
	}
	var body struct{ FolderIds []string }
	_ = json.Unmarshal([]byte(m.data), &body)
	if len(body.FolderIds) != 1 || body.FolderIds[0] != fsx.EncodeID(a) {
		t.Fatalf("folderIds = %v", body.FolderIds)
	}
	if _, ok := recv(t, onlyB); ok {
		t.Fatal("subscriber without access to a got its event")
	}
}

func TestLiveWatchExpiresAndIsCapped(t *testing.T) {
	l := newLive()
	dir := t.TempDir()
	l.watch(dir)
	l.watched[dir].lastSeen = time.Now().Add(-watchTTL - time.Second)
	l.pollFolders()
	if len(l.watched) != 0 {
		t.Fatal("stale watch kept")
	}
	for i := 0; i < maxWatched+5; i++ {
		l.watch(filepath.Join(dir, "missing", string(rune('a'+i%26)), time.Now().Format("150405.000000000")))
	}
	if len(l.watched) > maxWatched {
		t.Fatalf("watched = %d", len(l.watched))
	}
}

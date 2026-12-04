package api

import (
	"fmt"
	"net/http"
	"sync"
	"time"
)

// events is a minimal Server-Sent Events hub for live server status. Folder and
// storage changes come from the live watcher (live.go) on the same stream.
type events struct {
	mu   sync.Mutex
	stop chan struct{} // closed when the server shuts down
}

func newEvents() *events { return &events{stop: make(chan struct{})} }

// Shutdown tells every open stream that the server is stopping and ends it,
// so browsers show "offline" at once (and http.Server.Shutdown is not held up
// by long-lived streams). New streams after a restart get a fresh channel.
func (e *events) Shutdown() {
	e.mu.Lock()
	close(e.stop)
	e.stop = make(chan struct{})
	e.mu.Unlock()
}

func (e *events) current() chan struct{} {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.stop
}

func (a *API) eventStream(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	rc := http.NewResponseController(w)
	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Accel-Buffering", "no")
	stop := a.events.current()
	send := func(event, data string) bool {
		if _, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, data); err != nil {
			return false
		}
		return rc.Flush() == nil
	}
	// retry: browsers reconnect 3 s after the stream ends.
	if _, err := fmt.Fprint(w, "retry: 3000\n"); err != nil {
		return
	}
	if !send("hello", `{"status":"online"}`) {
		return
	}
	sub := a.live.subscribe(c.sb)
	defer a.live.unsubscribe(sub)
	tick := time.NewTicker(15 * time.Second)
	defer tick.Stop()
	for {
		select {
		case m := <-sub.ch:
			if !send(m.event, m.data) {
				return
			}
		case <-r.Context().Done():
			return
		case <-stop:
			send("shutdown", `{"status":"offline"}`)
			return
		case <-tick.C:
			if !send("heartbeat", `{"status":"online"}`) {
				return
			}
		}
	}
}

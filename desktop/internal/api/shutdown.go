package api

import (
	"encoding/json"
	"log/slog"
	"net/http"
	"sync"
	"time"

	"lanova/desktop/internal/activity"
	"lanova/desktop/internal/auth"
	"lanova/desktop/internal/hostpower"
)

// Remote shutdown (docs/API.md "Shutting down the host").

// ActivityShutdown records a shutdown request or its cancellation.
const ActivityShutdown = "shutdown"

// uploadQuiet: a chunked upload that received data more recently keeps a
// shutdown with afterTasks waiting.
const uploadQuiet = 2 * time.Minute

type shutdownState struct {
	AfterTasks  bool    `json:"afterTasks"`
	RequestedBy string  `json:"requestedBy"`
	RequestedAt string  `json:"requestedAt"`
	StartsAt    *string `json:"startsAt"`
}

type shutdownInfo struct {
	Available bool           `json:"available"`
	Pending   *shutdownState `json:"pending"`
}

type shutdownCtl struct {
	mu      sync.Mutex
	pending *shutdownState
	gen     int  // bumped on every new request and cancel; stops stale waiters
	started bool // the OS countdown is running
	// pollEvery is how often a waiting request checks for pending work.
	pollEvery time.Duration
}

func newShutdownCtl() *shutdownCtl { return &shutdownCtl{pollEvery: 2 * time.Second} }

func (a *API) powerRunner() hostpower.Runner { return a.Power }

// isAdmin: the built-in root account, a user with every permission, or a
// member of the built-in Administrator role.
func isAdmin(u *auth.User) bool {
	if u.IsRoot || u.AllPermissions {
		return true
	}
	for _, r := range u.Roles {
		if r.Slug == "administrator" {
			return true
		}
	}
	return false
}

func (a *API) shutdownAvailable(c *reqCtx) bool {
	return a.AllowRemoteShutdown != nil && a.AllowRemoteShutdown() && isAdmin(c.user) && a.powerRunner().Supported()
}

func (a *API) shutdownPending() *shutdownState {
	a.shutdown.mu.Lock()
	defer a.shutdown.mu.Unlock()
	if a.shutdown.pending == nil {
		return nil
	}
	s := *a.shutdown.pending
	return &s
}

func (a *API) shutdownInfo(c *reqCtx) shutdownInfo {
	return shutdownInfo{Available: a.shutdownAvailable(c), Pending: a.shutdownPending()}
}

// broadcastShutdown sends `hostShutdown` with the state (or null) to every stream.
func (a *API) broadcastShutdown(s *shutdownState) {
	b, _ := json.Marshal(s)
	a.live.broadcast(liveMsg{event: "hostShutdown", data: string(b)})
}

// hostBusy reports pending work that a shutdown with afterTasks waits for.
func (a *API) hostBusy() bool {
	a.tasks.mu.Lock()
	tasks := append([]*task(nil), a.tasks.tasks...)
	a.tasks.mu.Unlock()
	for _, t := range tasks {
		switch t.snapshot().Status {
		case "queued", "running", "paused":
			return true
		}
	}
	if a.dups.Busy() {
		return true
	}
	now := time.Now()
	a.uploads.mu.Lock()
	defer a.uploads.mu.Unlock()
	for _, s := range a.uploads.byID {
		s.mu.Lock()
		recent := s.State == "uploading" && now.Sub(s.touched) < uploadQuiet
		s.mu.Unlock()
		if recent {
			return true
		}
	}
	return false
}

func (a *API) getShutdown(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	writeJSON(w, http.StatusOK, a.shutdownPending())
}

func (a *API) requestShutdown(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !a.shutdownAvailable(c) {
		writeErr(w, http.StatusForbidden, "forbidden", "Shutting down this device from the browser is not allowed.")
		return
	}
	var body struct {
		AfterTasks bool `json:"afterTasks"`
	}
	if err := decode(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid", "Invalid request.")
		return
	}
	ctl := a.shutdown
	ctl.mu.Lock()
	if ctl.pending != nil {
		ctl.mu.Unlock()
		writeErr(w, http.StatusConflict, "already_scheduled", "A shutdown is already scheduled.")
		return
	}
	ctl.gen++
	gen := ctl.gen
	ctl.pending = &shutdownState{AfterTasks: body.AfterTasks, RequestedBy: c.user.Name(), RequestedAt: time.Now().UTC().Format(time.RFC3339)}
	ctl.mu.Unlock()

	slog.Info("host shutdown requested", "user", c.user.Username, "ip", c.ip, "afterTasks", body.AfterTasks)
	a.Activity.RecordEvent(r.Context(), activity.Event{Type: ActivityShutdown, UserID: c.user.ID, Actor: c.user.Name(), IP: c.ip, Device: c.device(),
		Message: "Host shutdown requested", Details: map[string]any{"action": "requested", "afterTasks": body.AfterTasks}})

	if body.AfterTasks {
		a.broadcastShutdown(a.shutdownPending())
		go a.waitAndShutdown(gen)
	} else if err := a.startCountdown(gen); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal", "The shutdown could not be started.")
		return
	}
	writeJSON(w, http.StatusAccepted, a.shutdownPending())
}

// waitAndShutdown polls until no work is pending, then starts the countdown.
func (a *API) waitAndShutdown(gen int) {
	for {
		a.shutdown.mu.Lock()
		stale := a.shutdown.gen != gen || a.shutdown.pending == nil
		every := a.shutdown.pollEvery
		a.shutdown.mu.Unlock()
		if stale {
			return
		}
		if !a.hostBusy() {
			_ = a.startCountdown(gen)
			return
		}
		time.Sleep(every)
	}
}

// startCountdown runs the OS command and sets startsAt. On failure the request is dropped.
func (a *API) startCountdown(gen int) error {
	ctl := a.shutdown
	ctl.mu.Lock()
	if ctl.gen != gen || ctl.pending == nil {
		ctl.mu.Unlock()
		return nil
	}
	err := a.powerRunner().Schedule()
	if err != nil {
		ctl.pending = nil
		ctl.gen++
		ctl.mu.Unlock()
		slog.Error("host shutdown failed", "err", err)
		a.broadcastShutdown(nil)
		return err
	}
	at := time.Now().Add(hostpower.Countdown).UTC().Format(time.RFC3339)
	ctl.pending.StartsAt = &at
	ctl.started = true
	ctl.mu.Unlock()
	slog.Info("host shutdown countdown started", "startsAt", at)
	a.broadcastShutdown(a.shutdownPending())
	return nil
}

func (a *API) cancelShutdown(w http.ResponseWriter, r *http.Request, c *reqCtx) {
	if !isAdmin(c.user) {
		writeErr(w, http.StatusForbidden, "forbidden", "Only an administrator can cancel a shutdown.")
		return
	}
	ctl := a.shutdown
	ctl.mu.Lock()
	if ctl.pending == nil {
		ctl.mu.Unlock()
		writeErr(w, http.StatusNotFound, "not_found", "No shutdown is pending.")
		return
	}
	var err error
	if ctl.started {
		err = a.powerRunner().Cancel()
	}
	ctl.pending, ctl.started = nil, false
	ctl.gen++
	ctl.mu.Unlock()
	if err != nil {
		slog.Error("cancelling the host shutdown failed", "err", err)
	}
	slog.Info("host shutdown cancelled", "user", c.user.Username, "ip", c.ip)
	a.Activity.RecordEvent(r.Context(), activity.Event{Type: ActivityShutdown, UserID: c.user.ID, Actor: c.user.Name(), IP: c.ip, Device: c.device(),
		Message: "Host shutdown cancelled", Details: map[string]any{"action": "cancelled"}})
	a.broadcastShutdown(nil)
	w.WriteHeader(http.StatusNoContent)
}

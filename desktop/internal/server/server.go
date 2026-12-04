// Package server runs the embedded web server: the shared web UI at "/" and
// the REST API at "/api". It supports start / stop / restart at runtime.
package server

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"sync"
	"syscall"
	"time"

	"lanova/desktop/internal/config"
	"lanova/desktop/internal/netinfo"
	"lanova/desktop/internal/webui"
)

type State string

const (
	Stopped  State = "stopped"
	Starting State = "starting"
	Running  State = "running"
	Stopping State = "stopping"
	Failed   State = "error"
)

// Status is shown by the GUI, the CLI and (partly) the web UI.
type Status struct {
	State     State             `json:"state"`
	Port      int               `json:"port"`
	Bind      []string          `json:"bind"` // empty = all interfaces
	StartedAt *time.Time        `json:"startedAt,omitempty"`
	Error     string            `json:"error,omitempty"`
	Addresses []netinfo.Address `json:"addresses"`
	WebUI     bool              `json:"webUI"` // false when the build has no embedded frontend
}

// Manager owns the HTTP server lifecycle. It is safe for concurrent use.
type Manager struct {
	mu        sync.Mutex
	api       http.Handler
	srv       *http.Server
	status    Status
	cancel    context.CancelFunc
	listeners []net.Listener
	onChange  []func(Status)
	onStop    []func()
	// WebTheme returns the configured web interface theme; read on every page
	// load, so a change applies on the next reload without a restart.
	WebTheme func() string
}

// OnStop registers a hook run when the server begins stopping (before
// in-flight requests are drained), e.g. to end long-lived event streams.
func (m *Manager) OnStop(fn func()) {
	m.mu.Lock()
	m.onStop = append(m.onStop, fn)
	m.mu.Unlock()
}

// New creates a stopped manager. api handles everything under /api/.
func New(api http.Handler) *Manager {
	return &Manager{api: api, status: Status{State: Stopped, WebUI: webui.Available()}}
}

// OnChange registers a callback for status changes (start, stop, address change).
func (m *Manager) OnChange(fn func(Status)) {
	m.mu.Lock()
	m.onChange = append(m.onChange, fn)
	m.mu.Unlock()
}

func (m *Manager) Status() Status {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.status
	if s.State == Running {
		s.Addresses = netinfo.Addresses(s.Port, s.Bind)
	}
	return s
}

func (m *Manager) notify() {
	s := m.Status()
	m.mu.Lock()
	fns := append([]func(Status){}, m.onChange...)
	m.mu.Unlock()
	for _, fn := range fns {
		fn(s)
	}
}

// Handler builds the full request pipeline (exported for tests).
func (m *Manager) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.Handle("/api/", m.api)
	mux.Handle("/", webui.Handler(func() string {
		if m.WebTheme == nil {
			return ""
		}
		return m.WebTheme()
	}))
	return chain(mux, recoverer, securityHeaders, accessLog, lanOnly, hostCheck)
}

// ErrPortInUse is returned (as *PortInUseError) when another program already uses the port.
var ErrPortInUse = errors.New("port already in use")

// ErrAlreadyRunning is returned by Start when the server is running already.
var ErrAlreadyRunning = errors.New("server is already running")

// PortInUseError carries the port for translated messages.
type PortInUseError struct{ Port int }

func (e *PortInUseError) Error() string {
	return fmt.Sprintf("port %d is used by another program; choose a different port", e.Port)
}

func (e *PortInUseError) Unwrap() error { return ErrPortInUse }

// Start listens on the configured addresses. Loopback is always included so
// the host itself can open the UI even when only specific interfaces are bound.
func (m *Manager) Start(cfg config.ServerConfig) error {
	m.mu.Lock()
	if m.status.State == Running || m.status.State == Starting {
		m.mu.Unlock()
		return ErrAlreadyRunning
	}
	m.status = Status{State: Starting, Port: cfg.Port, Bind: append([]string(nil), cfg.BindAddresses...), WebUI: webui.Available()}
	m.mu.Unlock()
	m.notify()

	lns, err := listen(cfg)
	if err != nil {
		m.mu.Lock()
		m.status.State = Failed
		m.status.Error = err.Error()
		m.mu.Unlock()
		m.notify()
		return err
	}

	srv := &http.Server{
		Handler:           m.Handler(),
		ReadHeaderTimeout: 15 * time.Second,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    1 << 20,
		// No Read/WriteTimeout: large uploads and downloads may legitimately take hours.
	}
	ctx, cancel := context.WithCancel(context.Background())
	now := time.Now()
	m.mu.Lock()
	m.srv, m.cancel, m.listeners = srv, cancel, lns
	m.status.State = Running
	m.status.StartedAt = &now
	m.mu.Unlock()

	for _, ln := range lns {
		go func(ln net.Listener) {
			if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
				slog.Error("web server stopped unexpectedly", "addr", ln.Addr().String(), "err", err)
			}
		}(ln)
	}
	go netinfo.Watch(ctx, 5*time.Second, func([]netinfo.Interface) {
		slog.Info("network addresses changed")
		m.notify()
	})
	slog.Info("web server started", "port", cfg.Port, "bind", bindLabel(cfg.BindAddresses))
	m.notify()
	return nil
}

func listen(cfg config.ServerConfig) ([]net.Listener, error) {
	addrs := []string{fmt.Sprintf("0.0.0.0:%d", cfg.Port)}
	if len(cfg.BindAddresses) > 0 {
		addrs = []string{fmt.Sprintf("127.0.0.1:%d", cfg.Port)}
		for _, a := range cfg.BindAddresses {
			if a != "127.0.0.1" {
				addrs = append(addrs, fmt.Sprintf("%s:%d", a, cfg.Port))
			}
		}
	}
	var lns []net.Listener
	for _, a := range addrs {
		ln, err := net.Listen("tcp4", a)
		if err != nil {
			for _, l := range lns {
				l.Close()
			}
			if errors.Is(err, syscall.EADDRINUSE) || isAddrInUse(err) {
				return nil, &PortInUseError{Port: cfg.Port}
			}
			return nil, fmt.Errorf("listen on %s: %w", a, err)
		}
		lns = append(lns, ln)
	}
	return lns, nil
}

// Stop shuts down gracefully, letting in-flight requests finish within the timeout.
func (m *Manager) Stop(timeout time.Duration) error {
	m.mu.Lock()
	if m.status.State != Running {
		m.mu.Unlock()
		return nil
	}
	srv, cancel := m.srv, m.cancel
	m.status.State = Stopping
	hooks := append([]func(){}, m.onStop...)
	m.mu.Unlock()
	m.notify()
	for _, fn := range hooks {
		fn()
	}

	cancel()
	ctx, done := context.WithTimeout(context.Background(), timeout)
	defer done()
	err := srv.Shutdown(ctx)
	if err != nil {
		_ = srv.Close() // force-close connections still open after the timeout
	}
	m.mu.Lock()
	m.srv, m.cancel, m.listeners = nil, nil, nil
	m.status = Status{State: Stopped, Port: m.status.Port, Bind: m.status.Bind, WebUI: webui.Available()}
	m.mu.Unlock()
	slog.Info("web server stopped")
	m.notify()
	return nil
}

// Restart stops and starts again with a (possibly changed) configuration.
func (m *Manager) Restart(cfg config.ServerConfig) error {
	if err := m.Stop(10 * time.Second); err != nil {
		return err
	}
	return m.Start(cfg)
}

func bindLabel(b []string) any {
	if len(b) == 0 {
		return "all interfaces"
	}
	return b
}

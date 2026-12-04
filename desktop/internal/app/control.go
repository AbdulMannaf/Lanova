package app

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"lanova/desktop/internal/config"
	"lanova/desktop/internal/server"
	"lanova/desktop/internal/version"
)

// Instance describes the running Lanova process. It is written to
// <dataDir>/instance.json (owner-only) so CLI commands can control it over a
// loopback-only endpoint protected by a random token.
type Instance struct {
	PID     int    `json:"pid"`
	Mode    Mode   `json:"mode"`
	Port    int    `json:"controlPort"`
	Token   string `json:"token"`
	Version string `json:"version"`
}

func instanceFile(p config.Paths) string { return filepath.Join(p.DataDir, "instance.json") }

type controlServer struct {
	srv  *http.Server
	file string
}

func startControl(a *App) (*controlServer, error) {
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return nil, fmt.Errorf("start control endpoint: %w", err)
	}
	tok := make([]byte, 32)
	if _, err := rand.Read(tok); err != nil {
		ln.Close()
		return nil, err
	}
	inst := Instance{PID: os.Getpid(), Mode: a.Mode, Port: ln.Addr().(*net.TCPAddr).Port, Token: hex.EncodeToString(tok), Version: version.Version}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /status", func(w http.ResponseWriter, r *http.Request) {
		writeCtl(w, nil, a.Server.Status())
	})
	mux.HandleFunc("POST /server/start", func(w http.ResponseWriter, r *http.Request) {
		writeCtl(w, a.StartServer(false), a.Server.Status())
	})
	mux.HandleFunc("POST /server/stop", func(w http.ResponseWriter, r *http.Request) {
		writeCtl(w, a.StopServer(), a.Server.Status())
	})
	mux.HandleFunc("POST /server/restart", func(w http.ResponseWriter, r *http.Request) {
		writeCtl(w, a.RestartServer(), a.Server.Status())
	})
	mux.HandleFunc("POST /gui/show", func(w http.ResponseWriter, r *http.Request) {
		if a.OnShowWindow == nil {
			writeCtl(w, errors.New("the running Lanova instance has no window (headless mode)"), a.Server.Status())
			return
		}
		a.OnShowWindow()
		writeCtl(w, nil, a.Server.Status())
	})
	mux.HandleFunc("POST /config/reload", func(w http.ResponseWriter, r *http.Request) {
		writeCtl(w, a.Config.Reload(), a.Server.Status())
	})
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		want := "Bearer " + inst.Token
		if subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte(want)) != 1 {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		mux.ServeHTTP(w, r)
	})
	b, _ := json.Marshal(inst)
	file := instanceFile(a.Config.Paths())
	if err := config.WriteFileAtomic(file, b, 0o600); err != nil {
		ln.Close()
		return nil, err
	}
	srv := &http.Server{Handler: h, ReadHeaderTimeout: 5 * time.Second}
	go func() {
		if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			slog.Error("control endpoint stopped", "err", err)
		}
	}()
	return &controlServer{srv: srv, file: file}, nil
}

func (c *controlServer) close() {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_ = c.srv.Shutdown(ctx)
	_ = os.Remove(c.file)
}

type ctlResponse struct {
	Error  string        `json:"error,omitempty"`
	Status server.Status `json:"status"`
}

func writeCtl(w http.ResponseWriter, err error, s server.Status) {
	res := ctlResponse{Status: s}
	code := http.StatusOK
	if err != nil {
		res.Error = err.Error()
		code = http.StatusConflict
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(res)
}

// ErrNotRunning means no Lanova instance answers on this machine.
var ErrNotRunning = errors.New("Lanova is not running")

// FindInstance returns the running instance, removing a stale instance file.
func FindInstance(p config.Paths) (*Instance, error) {
	b, err := os.ReadFile(instanceFile(p))
	if err != nil {
		return nil, ErrNotRunning
	}
	var inst Instance
	if json.Unmarshal(b, &inst) != nil || inst.Port == 0 {
		_ = os.Remove(instanceFile(p))
		return nil, ErrNotRunning
	}
	if _, err := Control(&inst, http.MethodGet, "/status"); err != nil {
		if errors.Is(err, ErrNotRunning) {
			_ = os.Remove(instanceFile(p))
		}
		return nil, err
	}
	return &inst, nil
}

// Control sends a command to the running instance.
func Control(inst *Instance, method, path string) (server.Status, error) {
	req, _ := http.NewRequest(method, fmt.Sprintf("http://127.0.0.1:%d%s", inst.Port, path), nil)
	req.Header.Set("Authorization", "Bearer "+inst.Token)
	res, err := (&http.Client{Timeout: 30 * time.Second}).Do(req)
	if err != nil {
		return server.Status{}, ErrNotRunning
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusUnauthorized {
		return server.Status{}, ErrNotRunning
	}
	var out ctlResponse
	if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
		return server.Status{}, fmt.Errorf("unexpected response from running instance: %w", err)
	}
	if out.Error != "" {
		return out.Status, errors.New(out.Error)
	}
	return out.Status, nil
}

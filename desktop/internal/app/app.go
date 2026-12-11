// Package app wires configuration, logging, database and the web server
// together. The GUI, the CLI and the headless server all use this package, so
// they share the same configuration, database and behaviour.
package app

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"

	"lanova/desktop/internal/activity"
	"lanova/desktop/internal/api"
	"lanova/desktop/internal/auth"
	"lanova/desktop/internal/config"
	"lanova/desktop/internal/db"
	"lanova/desktop/internal/files"
	"lanova/desktop/internal/fsx"
	"lanova/desktop/internal/logs"
	"lanova/desktop/internal/server"
	"lanova/desktop/internal/version"
)

// Mode identifies how the process was started.
type Mode string

const (
	ModeGUI      Mode = "gui"
	ModeHeadless Mode = "headless"
	ModeCLI      Mode = "cli" // short-lived command; never starts the server
)

type Options struct {
	Mode    Mode
	Console bool // also log to stderr
}

type App struct {
	Mode     Mode
	Config   *config.Store
	DB       *db.DB
	Activity *activity.Recorder
	Auth     *auth.Service
	Trash    *files.Trash
	Server   *server.Manager
	Log      *slog.Logger

	logCloser io.Closer
	control   *controlServer
	lastState server.State

	// OnShowWindow is set by the GUI; a second GUI launch asks the running one to show itself.
	OnShowWindow func()

	// Overrides from `lanova serve --port/--bind` apply for the whole life of
	// this process, so `lanova server stop/start/restart` keep using them.
	PortOverride int
	BindOverride []string // nil = no override
}

// ServerConfig is the saved server configuration with this process's overrides.
func (a *App) ServerConfig() config.ServerConfig {
	c := a.Config.Get().Server
	if a.PortOverride != 0 {
		c.Port = a.PortOverride
	}
	if a.BindOverride != nil {
		c.BindAddresses = a.BindOverride
	}
	return c
}

// Open initialises everything except the web server.
func Open(ctx context.Context, opt Options) (*App, error) {
	cfg, err := config.Open(config.DefaultPaths())
	if err != nil {
		return nil, err
	}
	paths := cfg.Paths()
	for _, d := range []string{paths.DataDir, paths.CacheDir, paths.LogDir} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			return nil, fmt.Errorf("create %s: %w", d, err)
		}
	}
	logger, closer, err := logs.Setup(paths.LogDir, cfg.Get().Logging, opt.Console)
	if err != nil {
		return nil, fmt.Errorf("set up logging: %w", err)
	}
	a := &App{Mode: opt.Mode, Config: cfg, Log: logger, logCloser: closer}

	d, err := db.Open(ctx, cfg.ResolvedDatabase())
	if err != nil {
		slog.Error("database error", "err", err)
		closer.Close()
		return nil, err
	}
	a.DB = d
	a.Activity = activity.New(d)
	a.Auth = auth.NewService(d)
	if err := a.Auth.Seed(ctx); err != nil { // built-in roles + default root/root on first start
		slog.Error("database error", "err", err)
		d.Close()
		closer.Close()
		return nil, fmt.Errorf("initialise users: %w", err)
	}
	a.Trash = files.NewTrash(d, paths.DataDir)
	// Lanova's own folders (database, trash, logs, config) are never modifiable through the API.
	fsx.ProtectAlso(paths.DataDir, paths.LogDir, paths.CacheDir, paths.ConfigDir)
	apiHandler := api.New(api.Deps{
		Status:   func() server.Status { return a.Server.Status() },
		Auth:     a.Auth,
		Activity: a.Activity,
		DB:       d,
		Trash:    a.Trash,
		MaxUploadBytes: func() int64 {
			return int64(a.Config.Get().Transfers.MaxUploadSizeGB) << 30
		},
		AppName:             func() string { return strings.TrimSpace(a.Config.Get().UI.AppName) },
		WebTheme:            func() string { return a.Config.Get().UI.WebTheme },
		ThumbDir:            filepath.Join(paths.CacheDir, "thumbs"),
		AllowRemoteShutdown: func() bool { return a.Config.Get().Server.AllowRemoteShutdown },
	})
	a.Server = server.New(apiHandler)
	a.Server.OnStop(apiHandler.Shutdown)
	a.Server.WebTheme = func() string { return a.Config.Get().UI.WebTheme }

	if opt.Mode != ModeCLI {
		if prev, _ := d.Meta(ctx, "app_version"); prev != version.Version {
			if prev != "" {
				slog.Info("application version changed", "from", prev, "to", version.Version)
			}
			_ = d.SetMeta(ctx, "app_version", version.Version)
		}
		slog.Info("application started", "version", version.Version, "mode", opt.Mode, "pid", os.Getpid())
		a.Activity.Record(ctx, activity.AppStart, "", "Lanova started", map[string]any{"version": version.Version, "mode": string(opt.Mode)})
		a.Server.OnChange(a.onServerChange)
	}
	return a, nil
}

// StartControl begins accepting CLI control requests from this machine and
// marks this process as the running instance. It fails when another instance runs.
func (a *App) StartControl() error {
	if inst, err := FindInstance(a.Config.Paths()); err == nil {
		return fmt.Errorf("Lanova is already running (process %d, %s mode); use `lanova server status`", inst.PID, inst.Mode)
	}
	c, err := startControl(a)
	if err != nil {
		return err
	}
	a.control = c
	return nil
}

func (a *App) onServerChange(s server.Status) {
	if s.State == a.lastState {
		return
	}
	a.lastState = s.State
	ctx := context.Background()
	switch s.State {
	case server.Running:
		a.Activity.Record(ctx, activity.ServerStart, "", "Web server started", map[string]any{"port": s.Port, "bind": s.Bind})
	case server.Stopped:
		a.Activity.Record(ctx, activity.ServerStop, "", "Web server stopped", nil)
	case server.Failed:
		a.Activity.Record(ctx, activity.ServerError, "", "Web server failed to start", map[string]any{"error": s.Error})
	}
}

// StartServer starts the web server with the current configuration and opens
// the browser when enabled (and allowed for this mode).
func (a *App) StartServer(openBrowser bool) error {
	c := a.ServerConfig()
	if err := a.Server.Start(c); err != nil {
		return err
	}
	if openBrowser && c.AutoOpenBrowser {
		url := fmt.Sprintf("http://localhost:%d/", c.Port)
		if err := OpenBrowser(url); err != nil {
			slog.Warn("could not open the browser", "err", err)
		}
	}
	return nil
}

func (a *App) StopServer() error { return a.Server.Stop(10 * time.Second) }

func (a *App) RestartServer() error { return a.Server.Restart(a.ServerConfig()) }

// Close stops the server and releases resources (graceful shutdown).
func (a *App) Close() {
	ctx := context.Background()
	if a.Server != nil {
		_ = a.Server.Stop(10 * time.Second)
	}
	if a.control != nil {
		a.control.close()
	}
	if a.Mode != ModeCLI && a.Activity != nil {
		a.Activity.Record(ctx, activity.AppStop, "", "Lanova stopped", nil)
		slog.Info("application stopped")
	}
	if a.DB != nil {
		if err := a.DB.Close(); err != nil && !errors.Is(err, os.ErrClosed) {
			slog.Error("close database", "err", err)
		}
	}
	if a.logCloser != nil {
		a.logCloser.Close()
	}
}

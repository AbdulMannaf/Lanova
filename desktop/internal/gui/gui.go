//go:build !headless

// Package gui is the native desktop window (Wails v2). It only provides host
// controls; file management lives exclusively in the web interface (ADR-10).
package gui

import (
	"context"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	"github.com/wailsapp/wails/v2/pkg/options/linux"
	"github.com/wailsapp/wails/v2/pkg/options/windows"
	"github.com/wailsapp/wails/v2/pkg/runtime"

	"lanova/desktop/internal/activity"
	"lanova/desktop/internal/app"
	"lanova/desktop/internal/autostart"
	"lanova/desktop/internal/config"
	"lanova/desktop/internal/crash"
	"lanova/desktop/internal/netinfo"
	"lanova/desktop/internal/server"
	"lanova/desktop/internal/sysinfo"
	"lanova/desktop/internal/uierr"
	"lanova/desktop/internal/version"
	"lanova/desktop/internal/webui"
)

// Run opens the window and blocks until it is closed. assets is the built GUI (gui/dist).
func Run(assets fs.FS) error {
	ctx := context.Background()
	// A second launch brings the existing window to the front and exits.
	if inst, err := app.FindInstance(config.DefaultPathsFromConfig()); err == nil && inst.Mode == app.ModeGUI {
		if _, err := app.Control(inst, http.MethodPost, "/gui/show"); err == nil {
			appendStartupNote(fmt.Sprintf("another Lanova window (process %d) is open; brought it to the front", inst.PID))
			return nil
		}
	}
	a, err := app.Open(ctx, app.Options{Mode: app.ModeGUI})
	if err != nil {
		Fatal("Lanova could not start", err.Error())
		return err
	}
	if err := a.StartControl(); err != nil {
		a.Close()
		Fatal("Lanova is already running", err.Error()+"\n\nClose the other Lanova window or stop `lanova serve` first.")
		return err
	}
	slog.Info("opening desktop window")
	b := &Bridge{app: a}
	start := options.Normal
	if slices.Contains(os.Args[1:], autostart.Flag) {
		start = options.Minimised // launched at sign-in (Start server on boot)
	}
	err = wails.Run(&options.App{
		WindowStartState: start,
		Title:            "Lanova",
		Width:            1040,
		Height:           720,
		MinWidth:         780,
		MinHeight:        540,
		AssetServer:      &assetserver.Options{Assets: assets},
		OnStartup:        b.startup,
		OnDomReady:       func(context.Context) { slog.Info("desktop window shown") },
		OnShutdown: func(context.Context) {
			slog.Info("desktop window closed by the user")
			a.Close()
		},
		Bind:             []any{b},
		BackgroundColour: &options.RGBA{R: 13, G: 14, B: 17, A: 255},
		SingleInstanceLock: &options.SingleInstanceLock{
			UniqueId: "lanova-desktop-host-6f1c",
			OnSecondInstanceLaunch: func(options.SecondInstanceData) {
				if b.ctx != nil {
					runtime.WindowUnminimise(b.ctx)
					runtime.WindowShow(b.ctx)
				}
			},
		},
		Windows: &windows.Options{Theme: windows.SystemDefault},
		Linux:   &linux.Options{ProgramName: "lanova", WindowIsTranslucent: false},
	})
	if err != nil {
		// Typical cause: WebView2 (Windows) or WebKitGTK (Linux) missing or broken.
		slog.Error("desktop window failed", "err", err)
		a.Close()
		Fatal("The Lanova window could not be opened", err.Error()+
			"\n\nWindows needs the Microsoft Edge WebView2 Runtime; Linux needs WebKitGTK 4.1."+
			"\nThe headless build (lanova-headless) runs without a window.")
	}
	return err
}

// appendStartupNote records why a GUI launch ended without opening a window
// (it has no console, and logging is not set up yet at that point).
func appendStartupNote(msg string) {
	if f, err := os.OpenFile(crash.File(), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600); err == nil {
		fmt.Fprintln(f, msg)
		f.Close()
	}
}

// Bridge methods are callable from the GUI as window.go.gui.Bridge.<Method>.
type Bridge struct {
	app *app.App
	ctx context.Context
}

func (b *Bridge) startup(ctx context.Context) {
	b.ctx = ctx
	b.app.OnShowWindow = func() {
		runtime.WindowUnminimise(ctx)
		runtime.WindowShow(ctx)
	}
	b.app.Server.OnChange(func(s server.Status) { runtime.EventsEmit(ctx, "server:status", s) })
	b.applyWindowTheme(b.app.Config.Get().UI.Theme)
	// Keep the sign-in registration pointing at this binary (moved or updated installs).
	if err := autostart.Sync(b.app.Config.Get().Server.StartOnBoot); err != nil {
		slog.Warn("start on boot registration failed", "err", err)
	}
	if b.app.Config.Get().Server.AutoStart {
		if err := b.app.StartServer(true); err != nil {
			slog.Error("auto-start failed", "err", err)
		}
	}
}

func (b *Bridge) Status() server.Status { return b.app.Server.Status() }

// Errors returned to the GUI are translatable JSON (see internal/uierr).

func (b *Bridge) Start() (server.Status, error) {
	err := b.app.StartServer(true)
	return b.app.Server.Status(), uierr.ForUI(err)
}

func (b *Bridge) Stop() (server.Status, error) {
	err := b.app.StopServer()
	return b.app.Server.Status(), uierr.ForUI(err)
}

func (b *Bridge) Restart() (server.Status, error) {
	err := b.app.RestartServer()
	return b.app.Server.Status(), uierr.ForUI(err)
}

// Preferences are the desktop window's language and theme, stored in lanova.json
// so they survive restarts and can also be set with `lanova config set ui.language hi`.
type Preferences struct {
	Language string `json:"language"`
	Theme    string `json:"theme"`
	AppName  string `json:"appName"`
	// WebTheme is the theme the web interface is served with (web/<theme>/).
	WebTheme string `json:"webTheme"`
}

func (b *Bridge) Preferences() Preferences {
	u := b.app.Config.Get().UI
	return Preferences{Language: u.Language, Theme: u.Theme, AppName: u.AppName, WebTheme: webui.Resolve(u.WebTheme)}
}

// WebThemes lists the web interface themes included in this build (default first).
func (b *Bridge) WebThemes() []string { return webui.Themes() }

// SavePreferences applies immediately (the GUI re-renders; the native title bar follows the theme).
func (b *Bridge) SavePreferences(p Preferences) (Preferences, error) {
	_, err := b.app.Config.Update(func(c *config.Config) {
		c.UI.Language = p.Language
		c.UI.Theme = p.Theme
		c.UI.AppName = strings.TrimSpace(p.AppName)
		if p.WebTheme != "" {
			c.UI.WebTheme = p.WebTheme
		}
	})
	if err != nil {
		return b.Preferences(), uierr.ForUI(err)
	}
	b.applyWindowTheme(p.Theme)
	b.app.Activity.Record(context.Background(), activity.ConfigChange, "", "Desktop preferences changed", map[string]any{"language": p.Language, "theme": p.Theme, "webTheme": p.WebTheme})
	return b.Preferences(), nil
}

// applyWindowTheme matches the native title bar (Windows) to the chosen theme.
func (b *Bridge) applyWindowTheme(theme string) {
	if b.ctx == nil {
		return
	}
	switch theme {
	case "dark":
		runtime.WindowSetDarkTheme(b.ctx)
	case "light":
		runtime.WindowSetLightTheme(b.ctx)
	default:
		runtime.WindowSetSystemDefaultTheme(b.ctx)
	}
}

// ServerSettings is the editable part of the server configuration.
type ServerSettings struct {
	Port            int      `json:"port"`
	BindAddresses   []string `json:"bindAddresses"`
	AutoOpenBrowser bool     `json:"autoOpenBrowser"`
	AutoStart       bool     `json:"autoStart"`
	StartOnBoot     bool     `json:"startOnBoot"`
}

func (b *Bridge) ServerSettings() ServerSettings {
	c := b.app.Config.Get().Server
	return ServerSettings{Port: c.Port, BindAddresses: c.BindAddresses, AutoOpenBrowser: c.AutoOpenBrowser, AutoStart: c.AutoStart, StartOnBoot: c.StartOnBoot}
}

// SaveServerSettings validates and saves. Port or interface changes take effect
// on the next (re)start; the GUI offers a restart when the server is running.
func (b *Bridge) SaveServerSettings(s ServerSettings) (ServerSettings, error) {
	before := b.app.Config.Get().Server
	_, err := b.app.Config.Update(func(c *config.Config) {
		c.Server.Port = s.Port
		c.Server.BindAddresses = s.BindAddresses
		c.Server.AutoOpenBrowser = s.AutoOpenBrowser
		c.Server.AutoStart = s.AutoStart
		c.Server.StartOnBoot = s.StartOnBoot
	})
	if err != nil {
		return b.ServerSettings(), uierr.ForUI(err)
	}
	if err := autostart.Sync(s.StartOnBoot); err != nil {
		slog.Error("start on boot registration failed", "err", err)
		return b.ServerSettings(), uierr.ForUI(err)
	}
	after := b.app.Config.Get().Server
	b.app.Activity.Record(context.Background(), activity.ConfigChange, "", "Server settings changed", map[string]any{
		"port": after.Port, "bind": after.BindAddresses, "autoOpenBrowser": after.AutoOpenBrowser, "autoStart": after.AutoStart, "startOnBoot": after.StartOnBoot,
		"restartNeeded": before.Port != after.Port || !slices.Equal(before.BindAddresses, after.BindAddresses),
	})
	return b.ServerSettings(), nil
}

// RemoteShutdown reports whether administrators may shut this computer down from the browser.
func (b *Bridge) RemoteShutdown() bool { return b.app.Config.Get().Server.AllowRemoteShutdown }

// SetRemoteShutdown saves the "Allow shutting down this device from the browser" setting.
func (b *Bridge) SetRemoteShutdown(on bool) (bool, error) {
	_, err := b.app.Config.Update(func(c *config.Config) { c.Server.AllowRemoteShutdown = on })
	if err != nil {
		return b.RemoteShutdown(), uierr.ForUI(err)
	}
	b.app.Activity.Record(context.Background(), activity.ConfigChange, "", "Remote shutdown setting changed", map[string]any{"allowRemoteShutdown": on})
	return on, nil
}

func (b *Bridge) Interfaces() ([]netinfo.Interface, error) {
	l, err := netinfo.Interfaces()
	return l, uierr.ForUI(err)
}

// About describes this installation.
type About struct {
	Version       string `json:"version"`
	HostName      string `json:"hostName"`
	PlatformLabel string `json:"platformLabel"`
	ConfigFile    string `json:"configFile"`
	DataDir       string `json:"dataDir"`
	Database      string `json:"database"`
	LogDir        string `json:"logDir"`
	CacheDir      string `json:"cacheDir"`
}

func (b *Bridge) About() About {
	p := b.app.Config.Paths()
	return About{
		Version: version.Version, HostName: sysinfo.HostName(), PlatformLabel: sysinfo.PlatformLabel(),
		ConfigFile: p.ConfigFile(), DataDir: p.DataDir, Database: b.app.Config.DatabasePath(), LogDir: p.LogDir, CacheDir: p.CacheDir,
	}
}

func (b *Bridge) Activity(limit int) ([]activity.Entry, error) {
	l, err := b.app.Activity.List(context.Background(), limit)
	return l, uierr.ForUI(err)
}

func (b *Bridge) CopyText(s string) error { return uierr.ForUI(runtime.ClipboardSetText(b.ctx, s)) }

// OpenURL opens only http(s) URLs of this server in the default browser.
func (b *Bridge) OpenURL(raw string) error {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return uierr.New("openUrl", fmt.Sprintf("refusing to open %q", raw), map[string]any{"url": raw})
	}
	runtime.BrowserOpenURL(b.ctx, u.String())
	return nil
}

// OpenFolder reveals one of Lanova's own directories in the file manager.
func (b *Bridge) OpenFolder(which string) error {
	p := b.app.Config.Paths()
	dirs := map[string]string{"config": p.ConfigDir, "data": p.DataDir, "logs": p.LogDir, "cache": p.CacheDir}
	d, ok := dirs[which]
	if !ok {
		return uierr.New("unknownFolder", fmt.Sprintf("unknown folder %q", which), nil)
	}
	if _, err := os.Stat(d); err != nil {
		return uierr.ForUI(err)
	}
	return uierr.ForUI(app.OpenBrowser(d))
}

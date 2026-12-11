// Package config loads, validates and atomically saves the application
// configuration shared by the GUI, the CLI and the headless server.
package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

// DefaultPort is the default web server port (see CONTRIBUTING.md). 7468 is
// unassigned to common software (unlike 8080, 8000, 3000, 5000, 5173, 8443…).
const DefaultPort = 7468

// legacyDefaultPort was the default before configVersion 1; configs that still
// carry it are moved to DefaultPort on load (a deliberately chosen port is kept).
const legacyDefaultPort = 8080

// currentConfigVersion is bumped when stored settings need a one-time upgrade.
const currentConfigVersion = 1

type Config struct {
	// ConfigVersion records one-time upgrades of stored settings (0 = pre-1.0 file).
	ConfigVersion int             `json:"configVersion"`
	Server        ServerConfig    `json:"server"`
	Database      DatabaseConfig  `json:"database"`
	Storage       StorageConfig   `json:"storage"`
	Tasks         TasksConfig     `json:"tasks"`
	Transfers     TransfersConfig `json:"transfers"`
	Logging       LoggingConfig   `json:"logging"`
	UI            UIConfig        `json:"ui"`
}

// UIConfig holds desktop window preferences. The web interface keeps its own
// per-browser preferences (theme, language) in the browser.
type UIConfig struct {
	// Language is an i18n folder code (i18n/locales/<code>), default "en".
	Language string `json:"language"`
	// Theme is "system" (follow the OS), "light" or "dark".
	Theme string `json:"theme"`
	// AppName is the display name shown in the desktop window and the web UI
	// (changeable only in the desktop app). Empty = the product name.
	AppName string `json:"appName"`
	// WebTheme is the default web interface theme (a web/<theme>/ folder, default
	// "aurora"); a browser may choose its own. Unknown or missing themes fall back
	// to aurora, then indigo, at serve time.
	WebTheme string `json:"webTheme"`
}

type ServerConfig struct {
	Port int `json:"port"`
	// BindAddresses limits the IPv4 addresses the server listens on.
	// Empty means every interface (0.0.0.0). Loopback is always included.
	BindAddresses   []string `json:"bindAddresses"`
	AutoOpenBrowser bool     `json:"autoOpenBrowser"`
	// AutoStart ("Start server on launch") starts the web server when the GUI opens. Default on.
	AutoStart bool `json:"autoStart"`
	// StartOnBoot ("Start server on boot") starts Lanova minimised when the user signs in
	// (Windows Run key / Linux XDG autostart, see internal/autostart). Default off.
	StartOnBoot bool `json:"startOnBoot"`
	// AllowRemoteShutdown lets administrators shut this computer down from the
	// web interface (docs/API.md "Shutting down the host"). Default off.
	AllowRemoteShutdown bool `json:"allowRemoteShutdown"`
}

type DatabaseConfig struct {
	// Driver is "sqlite" (default), "postgres", "mysql", "mariadb" or "sqlserver".
	Driver string `json:"driver"`
	// Path is the SQLite file; empty means <dataDir>/lanova.db.
	Path string `json:"path,omitempty"`
	// Server databases: structured connection fields. lanova.json is owner-only
	// (0600) because Password lives here; it is never logged (logs.IsSensitive).
	Host     string `json:"host,omitempty"`
	Port     int    `json:"port,omitempty"` // 0 = the driver's default port
	Database string `json:"database,omitempty"`
	User     string `json:"user,omitempty"`
	Password string `json:"password,omitempty"`
	// Params are extra driver options as a URL query, e.g. "sslmode=disable".
	Params string `json:"params,omitempty"`
	// DSN, when set, is used as-is instead of the fields above. It may contain a
	// password and is never logged.
	DSN string `json:"dsn,omitempty"`
}

// ServerDrivers are the database drivers that need a database server.
var ServerDrivers = []string{"postgres", "mysql", "mariadb", "sqlserver"}

// StorageConfig overrides default directories. Empty values use the OS defaults.
type StorageConfig struct {
	DataDir  string `json:"dataDir,omitempty"`
	LogDir   string `json:"logDir,omitempty"`
	CacheDir string `json:"cacheDir,omitempty"`
}

type TasksConfig struct {
	MaxConcurrent int `json:"maxConcurrent"`
}

type TransfersConfig struct {
	ChunkSizeMB     int `json:"chunkSizeMB"`
	MaxUploadSizeGB int `json:"maxUploadSizeGB"` // 0 = unlimited
}

type LoggingConfig struct {
	Level      string `json:"level"` // debug | info | warn | error
	MaxSizeMB  int    `json:"maxSizeMB"`
	MaxBackups int    `json:"maxBackups"`
	MaxAgeDays int    `json:"maxAgeDays"`
}

// Default returns the configuration used on first start.
func Default() Config {
	return Config{
		ConfigVersion: currentConfigVersion,
		Server:        ServerConfig{Port: DefaultPort, AutoOpenBrowser: true, AutoStart: true},
		Database:      DatabaseConfig{Driver: "sqlite"},
		Tasks:         TasksConfig{MaxConcurrent: 2},
		Transfers:     TransfersConfig{ChunkSizeMB: 8},
		Logging:       LoggingConfig{Level: "info", MaxSizeMB: 10, MaxBackups: 5, MaxAgeDays: 30},
		UI:            UIConfig{Language: "en", Theme: "system", WebTheme: "aurora"},
	}
}

// Validate reports every problem at once so the UI can show them together.
// Each problem has a stable translation key (desktop.errors.config.<key>) and an
// English message for the CLI and logs.
func (c Config) Validate() error {
	var errs []Problem
	add := func(key string, params map[string]any, format string, a ...any) {
		errs = append(errs, Problem{Key: key, Params: params, Message: fmt.Sprintf(format, a...)})
	}
	if c.Server.Port < 1 || c.Server.Port > 65535 {
		add("portRange", nil, "server port must be between 1 and 65535")
	}
	for _, a := range c.Server.BindAddresses {
		ip := net.ParseIP(a)
		if ip == nil || ip.To4() == nil {
			add("bindAddress", map[string]any{"address": a}, "bind address %q is not a valid IPv4 address", a)
		}
	}
	switch c.Database.Driver {
	case "sqlite":
	case "postgres", "mysql", "mariadb", "sqlserver":
		d := c.Database
		if strings.TrimSpace(d.DSN) == "" {
			if strings.TrimSpace(d.Host) == "" {
				add("dbHostRequired", map[string]any{"driver": d.Driver}, "a database server host (or a connection string) is required for %s", d.Driver)
			}
			if strings.TrimSpace(d.Database) == "" {
				add("dbNameRequired", map[string]any{"driver": d.Driver}, "a database name is required for %s", d.Driver)
			}
		}
		if d.Port < 0 || d.Port > 65535 {
			add("dbPort", nil, "database port must be between 1 and 65535")
		}
	default:
		add("dbDriver", map[string]any{"driver": c.Database.Driver}, "unknown database driver %q", c.Database.Driver)
	}
	if c.Tasks.MaxConcurrent < 1 || c.Tasks.MaxConcurrent > 64 {
		add("maxConcurrent", nil, "maximum concurrent tasks must be between 1 and 64")
	}
	if c.Transfers.ChunkSizeMB < 1 || c.Transfers.ChunkSizeMB > 512 {
		add("chunkSize", nil, "upload chunk size must be between 1 and 512 MB")
	}
	if c.Transfers.MaxUploadSizeGB < 0 {
		add("maxUpload", nil, "maximum upload size cannot be negative")
	}
	switch c.Logging.Level {
	case "debug", "info", "warn", "error":
	default:
		add("logLevel", map[string]any{"level": c.Logging.Level}, "unknown log level %q", c.Logging.Level)
	}
	for _, d := range []struct{ name, dir string }{{"data", c.Storage.DataDir}, {"log", c.Storage.LogDir}, {"cache", c.Storage.CacheDir}} {
		if d.dir != "" && !filepath.IsAbs(d.dir) {
			add("dirAbsolute", map[string]any{"dir": d.name}, "%s directory must be an absolute path", d.name)
		}
	}
	if !validLanguageCode(c.UI.Language) {
		add("language", map[string]any{"language": c.UI.Language}, "language %q is not a valid language code", c.UI.Language)
	}
	if len([]rune(c.UI.AppName)) > 40 {
		add("appName", nil, "application name must be at most 40 characters")
	}
	switch c.UI.Theme {
	case "system", "light", "dark":
	default:
		add("theme", map[string]any{"theme": c.UI.Theme}, "theme must be system, light or dark")
	}
	if c.UI.WebTheme != "" && !validThemeID(c.UI.WebTheme) {
		add("webTheme", map[string]any{"theme": c.UI.WebTheme}, "web theme %q is not a valid theme name", c.UI.WebTheme)
	}
	if len(errs) > 0 {
		return &ValidationError{Problems: errs}
	}
	return nil
}

// validLanguageCode accepts i18n folder codes such as "en", "hi", "pt-BR".
// Whether a catalog exists is checked by the UI (unknown codes fall back to English).
func validLanguageCode(s string) bool {
	if len(s) < 2 || len(s) > 12 {
		return false
	}
	for i, r := range s {
		ok := (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (i > 1 && r == '-')
		if !ok {
			return false
		}
	}
	return true
}

// Problem is one invalid setting.
type Problem struct {
	Key     string         `json:"key"`
	Params  map[string]any `json:"params,omitempty"`
	Message string         `json:"message"`
}

// ValidationError lists every invalid setting.
type ValidationError struct{ Problems []Problem }

func (e *ValidationError) Error() string {
	msgs := make([]string, len(e.Problems))
	for i, p := range e.Problems {
		msgs[i] = p.Message
	}
	return "invalid configuration: " + strings.Join(msgs, "; ")
}

// Store owns the config file. It is safe for concurrent use.
type Store struct {
	mu    sync.RWMutex
	paths Paths
	cfg   Config
}

// Open loads the config file, creating it with defaults when missing.
// Unknown fields are ignored and missing fields keep their defaults, so older
// and newer files remain readable across versions.
func Open(paths Paths) (*Store, error) {
	s := &Store{paths: paths, cfg: Default()}
	b, err := os.ReadFile(paths.ConfigFile())
	switch {
	case errors.Is(err, os.ErrNotExist):
		if err := s.write(s.cfg); err != nil {
			return nil, err
		}
		return s, nil
	case err != nil:
		return nil, fmt.Errorf("read config: %w", err)
	}
	cfg := Default()
	cfg.ConfigVersion = 0 // files without the field are pre-1.0
	if err := json.Unmarshal(b, &cfg); err != nil {
		return nil, fmt.Errorf("config file %s is not valid JSON: %w", paths.ConfigFile(), err)
	}
	upgraded := upgrade(&cfg)
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	s.cfg = cfg
	if upgraded {
		if err := s.write(cfg); err != nil {
			return nil, err
		}
	}
	return s, nil
}

// Reload re-reads the file (after another process, e.g. the CLI, changed it).
// The current configuration is kept when the file is invalid.
func (s *Store) Reload() error {
	fresh, err := Open(s.paths)
	if err != nil {
		return err
	}
	s.mu.Lock()
	s.cfg = fresh.Get()
	s.mu.Unlock()
	return nil
}

// upgrade applies one-time migrations of stored settings; reports whether anything changed.
func upgrade(c *Config) bool {
	if c.ConfigVersion >= currentConfigVersion {
		return false
	}
	if c.ConfigVersion < 1 && c.Server.Port == legacyDefaultPort {
		c.Server.Port = DefaultPort // 8080 was only ever the automatic default
	}
	c.ConfigVersion = currentConfigVersion
	return true
}

// Get returns a copy of the current configuration.
func (s *Store) Get() Config {
	s.mu.RLock()
	defer s.mu.RUnlock()
	c := s.cfg
	c.Server.BindAddresses = append([]string(nil), s.cfg.Server.BindAddresses...)
	return c
}

// Update applies fn to a copy, validates it and saves atomically. Nothing changes on error.
func (s *Store) Update(fn func(*Config)) (Config, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	next := s.cfg
	next.Server.BindAddresses = append([]string(nil), s.cfg.Server.BindAddresses...)
	fn(&next)
	if err := next.Validate(); err != nil {
		return s.cfg, err
	}
	if err := s.write(next); err != nil {
		return s.cfg, err
	}
	s.cfg = next
	return next, nil
}

// Paths returns the effective directories (defaults overridden by the config).
func (s *Store) Paths() Paths {
	c := s.Get()
	p := s.paths
	if c.Storage.DataDir != "" {
		p.DataDir = c.Storage.DataDir
	}
	if c.Storage.LogDir != "" {
		p.LogDir = c.Storage.LogDir
	}
	if c.Storage.CacheDir != "" {
		p.CacheDir = c.Storage.CacheDir
	}
	return p
}

// DatabasePath is the effective SQLite file path.
func (s *Store) DatabasePath() string {
	if p := s.Get().Database.Path; p != "" {
		return p
	}
	return filepath.Join(s.Paths().DataDir, "lanova.db")
}

func (s *Store) write(c Config) error {
	b, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	return WriteFileAtomic(s.paths.ConfigFile(), append(b, '\n'), 0o600)
}

// WriteFileAtomic writes to a temp file in the same directory, syncs it and
// renames it into place, so a crash never leaves a half-written file.
func WriteFileAtomic(path string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, "."+filepath.Base(path)+".tmp-*")
	if err != nil {
		return err
	}
	tmp := f.Name()
	defer os.Remove(tmp) // no-op after a successful rename
	if _, err := f.Write(data); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	if err := os.Chmod(tmp, perm); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// ResolvedDatabase returns the database settings with the SQLite path filled in.
func (s *Store) ResolvedDatabase() DatabaseConfig {
	c := s.Get().Database
	if c.Driver == "sqlite" && c.Path == "" {
		c.Path = s.DatabasePath()
	}
	return c
}

// validThemeID accepts web/<theme> folder names: lowercase letters, digits and dashes.
func validThemeID(s string) bool {
	if len(s) == 0 || len(s) > 32 || s[0] < 'a' || s[0] > 'z' {
		return false
	}
	for _, r := range s {
		if !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '-') {
			return false
		}
	}
	return true
}

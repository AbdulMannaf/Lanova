package config

import (
	"os"
	"path/filepath"
	"runtime"
)

// Paths are the OS-specific default locations. User data is always kept outside
// the installation directory so upgrades never overwrite it.
//
//	Windows: config %APPDATA%\Lanova, data %LOCALAPPDATA%\Lanova, cache %LOCALAPPDATA%\Lanova\Cache
//	Linux:   config $XDG_CONFIG_HOME/lanova, data $XDG_DATA_HOME/lanova, cache $XDG_CACHE_HOME/lanova
//
// LANOVA_HOME overrides everything (portable mode, tests): all dirs live below it.
type Paths struct {
	ConfigDir string
	DataDir   string
	CacheDir  string
	LogDir    string
}

// DefaultPaths resolves the default directories for the current OS.
func DefaultPaths() Paths {
	if home := os.Getenv("LANOVA_HOME"); home != "" {
		return Paths{
			ConfigDir: filepath.Join(home, "config"),
			DataDir:   filepath.Join(home, "data"),
			CacheDir:  filepath.Join(home, "cache"),
			LogDir:    filepath.Join(home, "logs"),
		}
	}
	if runtime.GOOS == "windows" {
		roaming := envOr("APPDATA", filepath.Join(userHome(), "AppData", "Roaming"))
		local := envOr("LOCALAPPDATA", filepath.Join(userHome(), "AppData", "Local"))
		data := filepath.Join(local, "Lanova")
		return Paths{
			ConfigDir: filepath.Join(roaming, "Lanova"),
			DataDir:   data,
			CacheDir:  filepath.Join(data, "Cache"),
			LogDir:    filepath.Join(data, "Logs"),
		}
	}
	data := filepath.Join(envOr("XDG_DATA_HOME", filepath.Join(userHome(), ".local", "share")), "lanova")
	return Paths{
		ConfigDir: filepath.Join(envOr("XDG_CONFIG_HOME", filepath.Join(userHome(), ".config")), "lanova"),
		DataDir:   data,
		CacheDir:  filepath.Join(envOr("XDG_CACHE_HOME", filepath.Join(userHome(), ".cache")), "lanova"),
		LogDir:    filepath.Join(envOr("XDG_STATE_HOME", filepath.Join(userHome(), ".local", "state")), "lanova", "logs"),
	}
}

// ConfigFile is the main configuration file; its location itself is not configurable
// (it is the anchor that points to every other location).
func (p Paths) ConfigFile() string { return filepath.Join(p.ConfigDir, "lanova.json") }

func envOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func userHome() string {
	h, err := os.UserHomeDir()
	if err != nil {
		return "."
	}
	return h
}

// DefaultPathsFromConfig returns the effective paths, honouring directory
// overrides stored in the config file (falls back to the OS defaults).
func DefaultPathsFromConfig() Paths {
	s, err := Open(DefaultPaths())
	if err != nil {
		return DefaultPaths()
	}
	return s.Paths()
}

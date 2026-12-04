//go:build !windows

package autostart

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

func desktopFile() (string, error) {
	dir := os.Getenv("XDG_CONFIG_HOME")
	if dir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		dir = filepath.Join(home, ".config")
	}
	return filepath.Join(dir, "autostart", "lanova.desktop"), nil
}

// quote escapes a path for a .desktop Exec line.
func quote(s string) string {
	bs := string(rune(92)) // backslash
	r := strings.NewReplacer(bs, bs+bs, `"`, bs+`"`, "`", bs+"`", "$", bs+"$")
	return `"` + r.Replace(s) + `"`
}

func install(exe string) error {
	f, err := desktopFile()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(f), 0o755); err != nil {
		return err
	}
	content := "[Desktop Entry]\nType=Application\nName=Lanova\nComment=Lanova file server\n" +
		"Exec=" + quote(exe) + " " + Flag + "\nIcon=lanova\nTerminal=false\nX-GNOME-Autostart-enabled=true\n"
	return os.WriteFile(f, []byte(content), 0o644)
}

func remove() error {
	f, err := desktopFile()
	if err != nil {
		return err
	}
	if err := os.Remove(f); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

func enabled() bool {
	f, err := desktopFile()
	if err != nil {
		return false
	}
	_, err = os.Stat(f)
	return err == nil
}

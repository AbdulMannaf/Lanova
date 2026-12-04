// Package autostart registers Lanova to start when the user signs in to the
// computer ("Start server on boot"): the desktop window starts minimised and,
// with "Start server on launch", starts the web server.
//
//   - Windows: HKCU\Software\Microsoft\Windows\CurrentVersion\Run\Lanova
//   - Linux:   $XDG_CONFIG_HOME/autostart/lanova.desktop (freedesktop autostart)
//
// Per user, no administrator rights needed.
package autostart

import (
	"os"
	"path/filepath"
)

// Flag is the command-line flag the registered command passes to the GUI.
const Flag = "--minimized"

// Executable is the program to register: the running binary, links resolved.
func Executable() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	if r, err := filepath.EvalSymlinks(exe); err == nil {
		exe = r
	}
	return exe, nil
}

// Sync makes the registration match enabled, pointing at the current binary
// (so a moved or updated installation keeps working).
func Sync(enabled bool) error {
	if !enabled {
		return remove()
	}
	exe, err := Executable()
	if err != nil {
		return err
	}
	return install(exe)
}

// Enabled reports whether a registration exists.
func Enabled() bool { return enabled() }

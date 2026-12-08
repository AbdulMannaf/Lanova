//go:build !windows

package reveal

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"time"
)

// Supported reports whether a graphical session is likely and a way to open
// the file manager exists (environment based, also for headless builds).
func Supported() bool {
	if runtime.GOOS != "linux" {
		return false
	}
	if os.Getenv("DISPLAY") == "" && os.Getenv("WAYLAND_DISPLAY") == "" {
		return false
	}
	for _, tool := range []string{"xdg-open", "gdbus", "dbus-send"} {
		if _, err := exec.LookPath(tool); err == nil {
			return true
		}
	}
	return false
}

// Reveal asks the file manager over D-Bus (org.freedesktop.FileManager1) to
// show the item, falling back to xdg-open on its folder.
func Reveal(path string, isDir bool) error {
	if !Supported() {
		return ErrUnsupported
	}
	uri := (&url.URL{Scheme: "file", Path: filepath.ToSlash(path)}).String()
	method := "ShowItems"
	if isDir {
		method = "ShowFolders"
	}
	if gdbus, err := exec.LookPath("gdbus"); err == nil {
		if run(gdbus, "call", "--session", "--dest", "org.freedesktop.FileManager1",
			"--object-path", "/org/freedesktop/FileManager1",
			"--method", "org.freedesktop.FileManager1."+method, "['"+uri+"']", "") == nil {
			return nil
		}
	}
	if ds, err := exec.LookPath("dbus-send"); err == nil {
		if run(ds, "--session", "--print-reply", "--dest=org.freedesktop.FileManager1",
			"/org/freedesktop/FileManager1", "org.freedesktop.FileManager1."+method,
			"array:string:"+uri, "string:") == nil {
			return nil
		}
	}
	xdg, err := exec.LookPath("xdg-open")
	if err != nil {
		return fmt.Errorf("no file manager could be opened")
	}
	dir := path
	if !isDir {
		dir = filepath.Dir(path)
	}
	cmd := exec.Command(xdg, dir)
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("could not start xdg-open: %w", err)
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

func run(name string, args ...string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return exec.CommandContext(ctx, name, args...).Run()
}

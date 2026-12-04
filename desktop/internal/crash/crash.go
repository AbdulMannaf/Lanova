// Package crash makes fatal errors visible and diagnosable. A GUI-subsystem
// program on Windows has no console, so without this a panic or a Go runtime
// fatal error would terminate the process silently.
package crash

import (
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"runtime/debug"
	"time"

	"lanova/desktop/internal/config"
)

// File returns the crash log path (<logDir>/crash.log).
func File() string { return filepath.Join(config.DefaultPathsFromConfig().LogDir, "crash.log") }

// Install routes Go runtime crash output (unrecovered panics in any goroutine,
// fatal runtime errors) to crash.log in addition to stderr.
func Install() {
	path := File()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return
	}
	fmt.Fprintf(f, "\n=== Lanova process %d started %s (args %q) ===\n", os.Getpid(), time.Now().Format(time.RFC3339), os.Args[1:])
	_ = debug.SetCrashOutput(f, debug.CrashOptions{})
}

// Recover handles a panic on the main goroutine: logs it, appends it to
// crash.log, shows it with show(title, message) and exits with code 2.
func Recover(show func(title, msg string)) {
	v := recover()
	if v == nil {
		return
	}
	stack := string(debug.Stack())
	slog.Error("fatal panic", "panic", v, "stack", stack)
	if f, err := os.OpenFile(File(), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600); err == nil {
		fmt.Fprintf(f, "panic: %v\n%s\n", v, stack)
		f.Close()
	}
	show("Lanova stopped unexpectedly", fmt.Sprintf("%v\n\nDetails were saved to:\n%s", v, File()))
	os.Exit(2)
}

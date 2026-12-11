//go:build !windows

package hostpower

import (
	"fmt"
	"log/slog"
	"os/exec"
	"runtime"
	"sync"
	"time"
)

// linuxRunner uses `shutdown -h +1`; when that fails it runs `systemctl
// poweroff` from a timer after the countdown.
type linuxRunner struct {
	mu    sync.Mutex
	timer *time.Timer
	viaOS bool
}

func newSystem() Runner { return &linuxRunner{} }

func (r *linuxRunner) Supported() bool {
	if runtime.GOOS != "linux" {
		return false
	}
	return has("shutdown") || has("systemctl")
}

func has(name string) bool {
	_, err := exec.LookPath(name)
	return err == nil
}

func (r *linuxRunner) Schedule() error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if has("shutdown") {
		if err := run("shutdown", "-h", "+1"); err == nil {
			r.viaOS = true
			return nil
		} else {
			slog.Warn("shutdown command failed, falling back to systemctl poweroff", "err", err)
		}
	}
	if !has("systemctl") {
		return fmt.Errorf("no shutdown command available")
	}
	r.viaOS = false
	r.timer = time.AfterFunc(Countdown, func() {
		if err := run("systemctl", "poweroff"); err != nil {
			slog.Error("systemctl poweroff failed", "err", err)
		}
	})
	return nil
}

func (r *linuxRunner) Cancel() error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.timer != nil {
		r.timer.Stop()
		r.timer = nil
	}
	if r.viaOS {
		r.viaOS = false
		return run("shutdown", "-c")
	}
	return nil
}

func run(name string, args ...string) error {
	if out, err := exec.Command(name, args...).CombinedOutput(); err != nil {
		return fmt.Errorf("%s %v: %w (%s)", name, args, err, out)
	}
	return nil
}

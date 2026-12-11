package hostpower

import (
	"fmt"
	"os/exec"
	"syscall"
)

type winRunner struct{}

func newSystem() Runner { return winRunner{} }

func (winRunner) Supported() bool { return true }

func (winRunner) Schedule() error { return run("shutdown", "/s", "/t", "60") }

func (winRunner) Cancel() error { return run("shutdown", "/a") }

func run(name string, args ...string) error {
	cmd := exec.Command(name, args...)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("%s %v: %w (%s)", name, args, err, out)
	}
	return nil
}

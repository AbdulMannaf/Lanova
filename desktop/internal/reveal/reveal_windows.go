package reveal

import (
	"fmt"
	"os/exec"
	"syscall"
)

// Supported reports whether Reveal can work here: always on Windows.
func Supported() bool { return true }

// Reveal opens Explorer at path: a folder is opened, a file is selected in
// its folder. Explorer exits with code 1 even on success, so it is started
// detached and never waited on for a result.
func Reveal(path string, isDir bool) error {
	cmd := exec.Command("explorer.exe")
	if isDir {
		cmd.SysProcAttr = &syscall.SysProcAttr{CmdLine: fmt.Sprintf(`explorer.exe "%s"`, path)}
	} else {
		cmd.SysProcAttr = &syscall.SysProcAttr{CmdLine: fmt.Sprintf(`explorer.exe /select,"%s"`, path)}
	}
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("could not start Explorer: %w", err)
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

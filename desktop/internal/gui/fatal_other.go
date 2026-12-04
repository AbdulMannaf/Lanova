//go:build !headless && !windows

package gui

import (
	"fmt"
	"os"
	"os/exec"
)

// Fatal prints the error and, when a desktop session is available, shows it with zenity/kdialog.
func Fatal(title, msg string) {
	fmt.Fprintln(os.Stderr, title+":", msg)
	if p, err := exec.LookPath("zenity"); err == nil {
		_ = exec.Command(p, "--error", "--title", title, "--text", msg).Run()
	} else if p, err := exec.LookPath("kdialog"); err == nil {
		_ = exec.Command(p, "--title", title, "--error", msg).Run()
	}
}

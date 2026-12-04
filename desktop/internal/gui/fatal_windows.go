//go:build !headless

package gui

import (
	"fmt"
	"os"

	"golang.org/x/sys/windows"
)

// Fatal shows a native error box (the GUI build has no console on Windows).
func Fatal(title, msg string) {
	fmt.Fprintln(os.Stderr, title+":", msg)
	t, _ := windows.UTF16PtrFromString(title)
	m, _ := windows.UTF16PtrFromString(msg)
	_, _ = windows.MessageBox(0, m, t, windows.MB_OK|windows.MB_ICONERROR)
}

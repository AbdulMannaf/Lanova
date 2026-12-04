//go:build headless

package main

import (
	"os"

	"lanova/desktop/internal/cli"
)

// guiRunner is nil: the headless build has no desktop window and no WebKitGTK/WebView2 dependency.
var guiRunner cli.GUIRunner

// showFatal prints errors; the headless build always has a console.
func showFatal(title, msg string) { os.Stderr.WriteString(title + ": " + msg + "\n") }

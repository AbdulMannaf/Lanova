// Command lanova is the Lanova desktop host: GUI (default), CLI and headless server.
package main

import (
	"os"

	"lanova/desktop/internal/cli"
	"lanova/desktop/internal/crash"
)

func main() {
	// GUI builds have no visible console: record fatal errors and panics in
	// <logDir>/crash.log and show them in a dialog instead of exiting silently.
	defer crash.Recover(showFatal)
	crash.Install()
	os.Exit(cli.Execute(guiRunner))
}

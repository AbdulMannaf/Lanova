//go:build !headless

package main

import (
	"embed"
	"io/fs"

	"lanova/desktop/internal/cli"
	"lanova/desktop/internal/gui"
)

// guiAssets is the built desktop GUI (gui/dist, produced by `npm run build` in gui/).
//
//go:embed all:gui/dist
var guiAssets embed.FS

var guiRunner cli.GUIRunner = func() error {
	sub, err := fs.Sub(guiAssets, "gui/dist")
	if err != nil {
		return err
	}
	return gui.Run(sub)
}

// showFatal displays a native error dialog (the GUI build has no console on Windows).
func showFatal(title, msg string) { gui.Fatal(title, msg) }

package cli

import (
	"os"

	"golang.org/x/term"
)

// terminalClear returns a function that clears the terminal and its scrollback, or nil when f is
// not a terminal (or cannot take ANSI sequences), so redirected output is never filled with codes.
func terminalClear(f *os.File) func() {
	if !term.IsTerminal(int(f.Fd())) || !enableVT(f) {
		return nil
	}
	return func() { f.WriteString("\x1b[H\x1b[2J\x1b[3J") }
}

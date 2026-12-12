//go:build !windows

package cli

import "os"

// enableVT: terminals on Linux and macOS handle ANSI escapes.
func enableVT(*os.File) bool { return true }

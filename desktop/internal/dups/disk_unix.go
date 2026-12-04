//go:build !windows

package dups

import (
	"fmt"
	"io/fs"
	"os"
	"syscall"
)

func cloudOnly(fs.FileInfo) bool { return false }

// diskKey identifies the file on disk (equal for hard links and bind mounts); "" = unknown.
func diskKey(path string) string {
	info, err := os.Lstat(path)
	if err != nil {
		return ""
	}
	if st, ok := info.Sys().(*syscall.Stat_t); ok {
		return fmt.Sprintf("%x:%x", st.Dev, st.Ino)
	}
	return ""
}

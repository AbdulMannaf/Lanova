//go:build !windows

package fsx

import (
	"io/fs"
	"syscall"
	"time"
)

// Hidden: dot files are hidden on Unix-like systems.
func Hidden(name string, _ fs.FileInfo) bool { return len(name) > 1 && name[0] == '.' }

// Times returns change (as creation fallback, Linux has no portable birth time) and access times.
func Times(info fs.FileInfo) (created, accessed time.Time) {
	if st, ok := info.Sys().(*syscall.Stat_t); ok {
		return info.ModTime(), time.Unix(st.Atim.Sec, st.Atim.Nsec)
	}
	return info.ModTime(), info.ModTime()
}

// ReadOnly reports whether the owner has no write permission.
func ReadOnly(info fs.FileInfo) bool { return info.Mode().Perm()&0o200 == 0 }

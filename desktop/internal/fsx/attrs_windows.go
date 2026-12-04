package fsx

import (
	"io/fs"
	"syscall"
	"time"
)

// Hidden reports Windows hidden/system attributes (or a leading dot).
func Hidden(name string, info fs.FileInfo) bool {
	if d, ok := info.Sys().(*syscall.Win32FileAttributeData); ok {
		if d.FileAttributes&(syscall.FILE_ATTRIBUTE_HIDDEN|syscall.FILE_ATTRIBUTE_SYSTEM) != 0 {
			return true
		}
	}
	return len(name) > 1 && name[0] == '.'
}

// Times returns creation and access times when the OS provides them.
func Times(info fs.FileInfo) (created, accessed time.Time) {
	if d, ok := info.Sys().(*syscall.Win32FileAttributeData); ok {
		return time.Unix(0, d.CreationTime.Nanoseconds()), time.Unix(0, d.LastAccessTime.Nanoseconds())
	}
	return info.ModTime(), info.ModTime()
}

// ReadOnly reports the read-only attribute.
func ReadOnly(info fs.FileInfo) bool {
	if d, ok := info.Sys().(*syscall.Win32FileAttributeData); ok {
		return d.FileAttributes&syscall.FILE_ATTRIBUTE_READONLY != 0
	}
	return info.Mode().Perm()&0o200 == 0
}

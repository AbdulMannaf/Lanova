package server

import (
	"errors"
	"os"
	"strings"
	"syscall"
)

// isAddrInUse also recognises Windows WSAEADDRINUSE (10048) and WSAEACCES (10013,
// returned when a port is reserved or excluded by the system).
func isAddrInUse(err error) bool {
	var se *os.SyscallError
	if errors.As(err, &se) {
		if errno, ok := se.Err.(syscall.Errno); ok && (errno == 10048 || errno == 10013) {
			return true
		}
	}
	return strings.Contains(strings.ToLower(err.Error()), "address already in use") ||
		strings.Contains(strings.ToLower(err.Error()), "only one usage of each socket address")
}

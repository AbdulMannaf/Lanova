package files

import (
	"errors"
	"syscall"
)

// ERROR_NOT_SAME_DEVICE (17): rename across drives.
func isCrossDevice(err error) bool {
	var errno syscall.Errno
	return errors.As(err, &errno) && errno == 17
}

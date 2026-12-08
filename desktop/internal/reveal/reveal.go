// Package reveal opens the host's file manager at a file or folder
// ("Show in file manager"), for requests made on the host itself.
package reveal

import "errors"

// ErrUnsupported: this host cannot open a file manager (no desktop session).
var ErrUnsupported = errors.New("this host cannot open a file manager")

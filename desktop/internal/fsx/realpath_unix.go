//go:build !windows

package fsx

import "path/filepath"

// realPath resolves symbolic links of an existing path.
func realPath(p string) (string, error) { return filepath.EvalSymlinks(p) }

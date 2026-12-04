//go:build !windows

package files

// markHidden: the leading dot of .lanova-trash already hides it.
func markHidden(string) {}

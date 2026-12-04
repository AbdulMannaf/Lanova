//go:build !windows

package cli

func attachConsole() {}

func startedByDoubleClick() bool { return false }

//go:build !windows

package videostream

import "os/exec"

func hideWindow(*exec.Cmd) {}

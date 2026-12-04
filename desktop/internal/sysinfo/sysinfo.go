// Package sysinfo describes the host for ServerInfo.
package sysinfo

import (
	"os"
	"runtime"
)

// Platform is the frontend OsFamily value ("windows" | "linux").
func Platform() string { return runtime.GOOS }

// HostName returns the computer name.
func HostName() string {
	h, err := os.Hostname()
	if err != nil || h == "" {
		return "Lanova host"
	}
	return h
}

// PlatformLabel returns a friendly OS name such as "Windows 11 Pro" or "Ubuntu 24.04 LTS".
func PlatformLabel() string {
	if l := platformLabel(); l != "" {
		return l
	}
	return runtime.GOOS
}

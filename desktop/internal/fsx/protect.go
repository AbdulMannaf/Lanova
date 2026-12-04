package fsx

import (
	"errors"
	"path/filepath"
	"strings"
	"sync"
)

// Protection levels reported to clients (FileItem.protected).
const (
	ProtectNone = ""
	ProtectItem = "item" // the item itself cannot be renamed, moved or deleted
	ProtectTree = "tree" // nothing inside can be modified either
)

// ErrProtected is returned for operations on protected locations.
var ErrProtected = errors.New("this is a protected system location")

// Protected locations are enforced for every user (including root) and every
// API request; the per-OS lists are in protect_windows.go / protect_unix.go.
type protector struct {
	trees []string        // system folders: item and all contents read-only
	items []string        // container folders: only the folder itself
	names map[string]bool // file/folder names protected on any drive root (pagefile.sys…)
}

var (
	protOnce sync.Once
	prot     protector
	extra    []string
	extraMu  sync.Mutex
)

// ProtectAlso adds application-specific protected trees (Lanova's data folder).
// Call before the first check.
func ProtectAlso(paths ...string) {
	extraMu.Lock()
	defer extraMu.Unlock()
	for _, p := range paths {
		if p != "" {
			extra = append(extra, filepath.Clean(p))
		}
	}
}

func current() *protector {
	protOnce.Do(func() {
		prot = osProtected()
		extraMu.Lock()
		prot.trees = append(prot.trees, extra...)
		extraMu.Unlock()
	})
	return &prot
}

// Protection returns the protection level of path ("", "item" or "tree").
func Protection(path string) string {
	path = filepath.Clean(path)
	for _, v := range Volumes() {
		if samePath(v.MountPath, path) {
			return ProtectItem // drives, volumes and mounted partitions
		}
	}
	p := current()
	vol, hasVol := VolumeFor(path, Volumes())
	for _, t := range p.trees {
		if !within(t, path) {
			continue
		}
		// A drive mounted beneath a system folder (e.g. USB sticks under
		// /run/media/<user>/…) is not part of that system folder.
		if hasVol && !within(vol.MountPath, t) && within(t, vol.MountPath) {
			continue
		}
		return ProtectTree
	}
	for _, it := range p.items {
		if samePath(it, path) {
			return ProtectItem
		}
	}
	if p.names[strings.ToLower(filepath.Base(path))] {
		if _, ok := VolumeFor(path, Volumes()); ok && isDriveChild(path) {
			return ProtectTree
		}
	}
	return ProtectNone
}

func isDriveChild(path string) bool {
	parent := filepath.Dir(path)
	for _, v := range Volumes() {
		if samePath(v.MountPath, parent) {
			return true
		}
	}
	return false
}

// CheckModify refuses renaming, moving, trashing or deleting path.
func CheckModify(path string) error {
	if Protection(path) != ProtectNone {
		return ErrProtected
	}
	return nil
}

// CheckWriteInto refuses creating or placing items inside dir.
func CheckWriteInto(dir string) error {
	if Protection(dir) == ProtectTree {
		return ErrProtected
	}
	return nil
}

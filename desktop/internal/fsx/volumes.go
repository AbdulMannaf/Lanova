// Package fsx is the host filesystem layer: drives/volumes, opaque item ids,
// and the sandbox that confines every path to a user's accessible locations.
package fsx

import (
	"sync"
	"time"
)

// Volume is a drive or mounted filesystem.
type Volume struct {
	MountPath  string `json:"mountPath"`
	Label      string `json:"label"`
	Kind       string `json:"kind"` // internal | removable | system | network
	FileSystem string `json:"fileSystem"`
	TotalBytes uint64 `json:"totalBytes"`
	FreeBytes  uint64 `json:"freeBytes"`
	ReadOnly   bool   `json:"readOnly"`
}

var (
	volMu    sync.Mutex
	volCache []Volume
	volAt    time.Time
)

// Volumes lists the drives/volumes of this computer (OS-specific). Results are
// cached for a few seconds: protection checks call it for every listed item.
func Volumes() []Volume {
	volMu.Lock()
	defer volMu.Unlock()
	if volCache == nil || time.Since(volAt) > 3*time.Second {
		volCache, volAt = listVolumes(), time.Now()
	}
	return append([]Volume(nil), volCache...)
}

// VolumeFor returns the volume containing path (longest mount-path prefix).
func VolumeFor(path string, vols []Volume) (Volume, bool) {
	best := -1
	for i, v := range vols {
		if within(v.MountPath, path) && (best < 0 || len(v.MountPath) > len(vols[best].MountPath)) {
			best = i
		}
	}
	if best < 0 {
		return Volume{}, false
	}
	return vols[best], true
}

//go:build !windows

package fsx

import (
	"os"
	"path/filepath"
)

// osProtected is the Linux protected-folder list.
func osProtected() protector {
	p := protector{names: map[string]bool{}}
	// System folders: the folder and everything inside are read-only.
	p.trees = []string{
		"/bin", "/boot", "/dev", "/etc", "/lib", "/lib32", "/lib64", "/libx32", "/proc", "/root",
		"/run", "/sbin", "/snap", "/sys", "/usr", "/var", "/lost+found", "/efi",
	}
	for _, n := range []string{"lost+found"} {
		p.names[n] = true // per-filesystem lost+found at every mount root
	}
	// Containers: the folder itself is protected, its contents are not.
	p.items = []string{"/home", "/media", "/mnt", "/opt", "/srv", "/tmp"}
	for _, parent := range []string{"/home", "/media", "/run/media"} {
		if entries, err := os.ReadDir(parent); err == nil {
			for _, e := range entries {
				if e.IsDir() {
					p.items = append(p.items, filepath.Join(parent, e.Name())) // /home/<user>, /media/<user>
				}
			}
		}
	}
	return p
}

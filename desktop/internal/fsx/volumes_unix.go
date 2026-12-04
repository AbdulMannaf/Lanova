//go:build !windows

package fsx

import (
	"bufio"
	"os"
	"strings"

	"golang.org/x/sys/unix"
)

// Real (disk-backed) filesystems; pseudo filesystems (proc, tmpfs, overlay, squashfs snaps…) are skipped.
var realFS = map[string]bool{
	"ext2": true, "ext3": true, "ext4": true, "xfs": true, "btrfs": true, "zfs": true, "f2fs": true,
	"vfat": true, "exfat": true, "ntfs": true, "ntfs3": true, "fuseblk": true, "hfsplus": true,
	"jfs": true, "reiserfs": true, "iso9660": true, "udf": true, "nfs": true, "nfs4": true, "cifs": true, "smb3": true,
}

func listVolumes() []Volume {
	f, err := os.Open("/proc/self/mountinfo")
	if err != nil {
		return []Volume{statVolume("/", "system", "", false)}
	}
	defer f.Close()
	seen := map[string]bool{}
	var out []Volume
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		// id parent major:minor root mountpoint options ... - fstype source superoptions
		left, right, ok := strings.Cut(sc.Text(), " - ")
		if !ok {
			continue
		}
		lf, rf := strings.Fields(left), strings.Fields(right)
		if len(lf) < 6 || len(rf) < 1 {
			continue
		}
		mount := unescapeMount(lf[4])
		fsType := rf[0]
		if !realFS[fsType] || seen[mount] || skipMount(mount) {
			continue
		}
		seen[mount] = true
		kind := "internal"
		switch {
		case mount == "/":
			kind = "system"
		case strings.HasPrefix(mount, "/media/"), strings.HasPrefix(mount, "/run/media/"):
			kind = "removable"
		case fsType == "nfs" || fsType == "nfs4" || fsType == "cifs" || fsType == "smb3":
			kind = "network"
		}
		ro := strings.Contains(","+lf[5]+",", ",ro,")
		out = append(out, statVolume(mount, kind, fsType, ro))
	}
	if len(out) == 0 {
		out = append(out, statVolume("/", "system", "", false))
	}
	return out
}

func skipMount(m string) bool {
	for _, p := range []string{"/boot", "/snap", "/var/snap", "/var/lib/docker", "/proc", "/sys", "/dev", "/run/user", "/run/snapd"} {
		if m == p || strings.HasPrefix(m, p+"/") {
			return true
		}
	}
	return false
}

func statVolume(mount, kind, fsType string, ro bool) Volume {
	v := Volume{MountPath: mount, Kind: kind, FileSystem: fsType, ReadOnly: ro}
	var st unix.Statfs_t
	if unix.Statfs(mount, &st) == nil {
		v.TotalBytes = st.Blocks * uint64(st.Bsize)
		v.FreeBytes = st.Bavail * uint64(st.Bsize)
	}
	if mount == "/" {
		v.Label = "System"
	} else {
		parts := strings.Split(strings.TrimSuffix(mount, "/"), "/")
		v.Label = parts[len(parts)-1]
	}
	return v
}

// unescapeMount decodes octal escapes (\040 = space) used in mountinfo.
func unescapeMount(s string) string {
	if !strings.Contains(s, `\`) {
		return s
	}
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == '\\' && i+3 < len(s) {
			n := 0
			valid := true
			for _, c := range s[i+1 : i+4] {
				if c < '0' || c > '7' {
					valid = false
					break
				}
				n = n*8 + int(c-'0')
			}
			if valid {
				b.WriteByte(byte(n))
				i += 3
				continue
			}
		}
		b.WriteByte(s[i])
	}
	return b.String()
}

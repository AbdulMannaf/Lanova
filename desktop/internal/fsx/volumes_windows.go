package fsx

import (
	"os"
	"strings"

	"golang.org/x/sys/windows"
)

func listVolumes() []Volume {
	mask, err := windows.GetLogicalDrives()
	if err != nil {
		return nil
	}
	sysDrive := strings.ToUpper(strings.TrimSuffix(os.Getenv("SystemDrive"), `\`))
	var out []Volume
	for i := 0; i < 26; i++ {
		if mask&(1<<uint(i)) == 0 {
			continue
		}
		root := string(rune('A'+i)) + `:\`
		rootp, _ := windows.UTF16PtrFromString(root)
		typ := windows.GetDriveType(rootp)
		if typ == windows.DRIVE_NO_ROOT_DIR || typ == windows.DRIVE_UNKNOWN {
			continue
		}
		var label, fsName [windows.MAX_PATH + 1]uint16
		var serial, maxComp, flags uint32
		// Fails for removable drives without media: skip those.
		if err := windows.GetVolumeInformation(rootp, &label[0], uint32(len(label)), &serial, &maxComp, &flags, &fsName[0], uint32(len(fsName))); err != nil {
			continue
		}
		var free, total, totalFree uint64
		_ = windows.GetDiskFreeSpaceEx(rootp, &free, &total, &totalFree)
		v := Volume{
			MountPath:  root,
			Label:      windows.UTF16ToString(label[:]),
			FileSystem: windows.UTF16ToString(fsName[:]),
			TotalBytes: total,
			FreeBytes:  free,
			ReadOnly:   flags&windows.FILE_READ_ONLY_VOLUME != 0,
			Kind:       "internal",
		}
		switch typ {
		case windows.DRIVE_REMOVABLE, windows.DRIVE_CDROM:
			v.Kind = "removable"
		case windows.DRIVE_REMOTE:
			v.Kind = "network"
		}
		if strings.EqualFold(root[:2], sysDrive) {
			v.Kind = "system"
		}
		out = append(out, v)
	}
	return out
}

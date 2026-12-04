package dups

import (
	"fmt"
	"io/fs"
	"syscall"

	"golang.org/x/sys/windows"
)

// cloudOnly reports OneDrive-style placeholders: reading them would download them.
func cloudOnly(info fs.FileInfo) bool {
	d, ok := info.Sys().(*syscall.Win32FileAttributeData)
	const recall = windows.FILE_ATTRIBUTE_OFFLINE | windows.FILE_ATTRIBUTE_RECALL_ON_OPEN | windows.FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS
	return ok && d.FileAttributes&recall != 0
}

// diskKey identifies the file on disk (equal for hard links); "" = unknown.
func diskKey(path string) string {
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return ""
	}
	h, err := windows.CreateFile(p, 0, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS, 0)
	if err != nil {
		return ""
	}
	defer windows.CloseHandle(h)
	var i windows.ByHandleFileInformation
	if windows.GetFileInformationByHandle(h, &i) != nil || i.NumberOfLinks < 2 {
		return ""
	}
	return fmt.Sprintf("%x:%x:%x", i.VolumeSerialNumber, i.FileIndexHigh, i.FileIndexLow)
}

package fsx

import (
	"os"
	"path/filepath"
	"strings"
)

// osProtected is the Windows protected-folder list.
func osProtected() protector {
	sysDrive := os.Getenv("SystemDrive")
	if sysDrive == "" {
		sysDrive = "C:"
	}
	root := sysDrive + `\`
	env := func(k, def string) string {
		if v := os.Getenv(k); v != "" {
			return v
		}
		return def
	}
	p := protector{names: map[string]bool{}}
	// System folders: the folder and everything inside are read-only.
	p.trees = []string{
		env("SystemRoot", filepath.Join(root, "Windows")),
		env("ProgramFiles", filepath.Join(root, "Program Files")),
		env("ProgramFiles(x86)", filepath.Join(root, "Program Files (x86)")),
		env("ProgramW6432", filepath.Join(root, "Program Files")),
		env("ProgramData", filepath.Join(root, "ProgramData")),
		filepath.Join(root, "Recovery"),
		filepath.Join(root, "Boot"),
		filepath.Join(root, "Documents and Settings"),
		filepath.Join(root, "PerfLogs"),
	}
	// Per-drive system folders/files, protected at the root of every drive.
	for _, n := range []string{"System Volume Information", "$Recycle.Bin", "$WinREAgent", "Config.Msi", "pagefile.sys", "hiberfil.sys", "swapfile.sys", "DumpStack.log.tmp"} {
		p.names[strings.ToLower(n)] = true
	}
	// Containers: the folder itself is protected, its contents are not.
	users := filepath.Join(root, "Users")
	if prof := os.Getenv("USERPROFILE"); prof != "" {
		users = filepath.Dir(prof)
	}
	p.items = append(p.items, users, env("PUBLIC", filepath.Join(users, "Public")))
	if entries, err := os.ReadDir(users); err == nil {
		for _, e := range entries {
			if e.IsDir() {
				p.items = append(p.items, filepath.Join(users, e.Name())) // each profile folder
			}
		}
	}
	return p
}

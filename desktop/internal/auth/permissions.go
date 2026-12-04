// Package auth manages users, roles, permissions, accessible locations
// (scopes), sessions and login throttling. Every API request is checked here;
// the web UI only mirrors these rules.
package auth

// Permission ids are stable identifiers (never shown to users; UIs translate them).
const (
	PermBrowse          = "files.browse"
	PermRead            = "files.read"
	PermDownload        = "files.download"
	PermUpload          = "files.upload"
	PermCreate          = "files.create"
	PermRename          = "files.rename"
	PermCopy            = "files.copy"
	PermMove            = "files.move"
	PermTrash           = "files.trash"
	PermDeletePermanent = "files.deletePermanent"
	PermRestore         = "files.restore"
	PermArchive         = "files.archive"
	PermExtract         = "files.extract"
	PermStar            = "files.star"
	PermDevicesManage   = "devices.manage"
	PermActivityViewAll = "activity.viewAll"
)

// AllPermissions lists every permission in display order.
var AllPermissions = []string{
	PermBrowse, PermRead, PermDownload, PermUpload, PermCreate, PermRename, PermCopy, PermMove,
	PermTrash, PermDeletePermanent, PermRestore, PermArchive, PermExtract, PermStar,
	PermDevicesManage, PermActivityViewAll,
}

// writePermissions change the filesystem; without any of them a user is read-only.
var writePermissions = []string{PermUpload, PermCreate, PermRename, PermCopy, PermMove, PermTrash, PermDeletePermanent, PermRestore, PermArchive, PermExtract}

// builtinRoles are created on first start. Names are editable display names.
var builtinRoles = []struct {
	Slug, Name, Description string
	Perms                   []string
}{
	{"administrator", "Administrator", "Full access to files and host administration.", AllPermissions},
	{"editor", "Editor", "Browse, upload, change and delete files.", []string{PermBrowse, PermRead, PermDownload, PermUpload, PermCreate, PermRename, PermCopy, PermMove, PermTrash, PermRestore, PermArchive, PermExtract, PermStar}},
	{"viewer", "Viewer", "Browse, preview and download files.", []string{PermBrowse, PermRead, PermDownload, PermStar}},
}

func isKnownPermission(p string) bool {
	for _, x := range AllPermissions {
		if x == p {
			return true
		}
	}
	return false
}

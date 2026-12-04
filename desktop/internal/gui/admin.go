//go:build !headless

package gui

import (
	"context"
	"time"

	"github.com/wailsapp/wails/v2/pkg/runtime"

	"lanova/desktop/internal/auth"
	"lanova/desktop/internal/fsx"
	"lanova/desktop/internal/uierr"
)

// User, role and permission management (desktop app only, ADR-10).

// UserDTO is a user as shown in the desktop Users page.
type UserDTO struct {
	ID             int64        `json:"id"`
	Username       string       `json:"username"`
	DisplayName    string       `json:"displayName"`
	Enabled        bool         `json:"enabled"`
	IsRoot         bool         `json:"isRoot"`
	AllPermissions bool         `json:"allPermissions"`
	RoleIDs        []int64      `json:"roleIds"`
	Scopes         []auth.Scope `json:"scopes"`
	CreatedAt      string       `json:"createdAt"`
}

func toUserDTO(u *auth.User) UserDTO {
	d := UserDTO{ID: u.ID, Username: u.Username, DisplayName: u.DisplayName, Enabled: u.Enabled, IsRoot: u.IsRoot,
		AllPermissions: u.AllPermissions || u.IsRoot, RoleIDs: []int64{}, Scopes: []auth.Scope{}, CreatedAt: u.CreatedAt.Format(time.RFC3339)}
	for _, r := range u.Roles {
		d.RoleIDs = append(d.RoleIDs, r.ID)
	}
	if u.Scopes != nil {
		d.Scopes = u.Scopes
	}
	return d
}

func (b *Bridge) adminLog(msg string, details map[string]any) {
	b.app.Activity.Record(context.Background(), "user.change", "desktop", msg, details)
}

func (b *Bridge) Users() ([]UserDTO, error) {
	us, err := b.app.Auth.ListUsers(context.Background())
	if err != nil {
		return nil, uierr.ForUI(err)
	}
	out := make([]UserDTO, 0, len(us))
	for _, u := range us {
		out = append(out, toUserDTO(u))
	}
	return out, nil
}

// SaveUser creates (id 0) or updates a user, including roles and locations.
func (b *Bridge) SaveUser(id int64, in auth.UserInput) (UserDTO, error) {
	ctx := context.Background()
	nid, err := b.app.Auth.SaveUser(ctx, id, in)
	if err != nil {
		return UserDTO{}, uierr.ForUI(err)
	}
	u, err := b.app.Auth.GetUser(ctx, nid)
	if err != nil {
		return UserDTO{}, uierr.ForUI(err)
	}
	msg := "User updated"
	if id == 0 {
		msg = "User created"
	}
	b.adminLog(msg, map[string]any{"user": u.Username, "allPermissions": in.AllPermissions, "locations": len(in.Scopes)})
	return toUserDTO(u), nil
}

func (b *Bridge) DeleteUser(id int64) error {
	u, _ := b.app.Auth.GetUser(context.Background(), id)
	if err := b.app.Auth.DeleteUserID(context.Background(), id); err != nil {
		return uierr.ForUI(err)
	}
	if u != nil {
		b.adminLog("User deleted", map[string]any{"user": u.Username})
	}
	return nil
}

// UsesDefaultPassword is true while root still has the password "root".
func (b *Bridge) UsesDefaultPassword() bool {
	return b.app.Auth.UsesDefaultPassword(context.Background())
}

// RoleDTO adds how many users have the role.
type RoleDTO struct {
	auth.Role
	UserCount int `json:"userCount"`
}

func (b *Bridge) Roles() ([]RoleDTO, error) {
	ctx := context.Background()
	roles, err := b.app.Auth.ListRoles(ctx)
	if err != nil {
		return nil, uierr.ForUI(err)
	}
	users, _ := b.app.Auth.ListUsers(ctx)
	out := make([]RoleDTO, 0, len(roles))
	for _, r := range roles {
		n := 0
		for _, u := range users {
			for _, ur := range u.Roles {
				if ur.ID == r.ID {
					n++
				}
			}
		}
		if r.Permissions == nil {
			r.Permissions = []string{}
		}
		out = append(out, RoleDTO{Role: r, UserCount: n})
	}
	return out, nil
}

func (b *Bridge) SaveRole(id int64, in auth.RoleInput) (int64, error) {
	nid, err := b.app.Auth.SaveRole(context.Background(), id, in)
	if err != nil {
		return 0, uierr.ForUI(err)
	}
	b.adminLog("Role saved", map[string]any{"role": in.Name, "permissions": len(in.Permissions)})
	return nid, nil
}

func (b *Bridge) DeleteRole(id int64) error {
	if err := b.app.Auth.DeleteRole(context.Background(), id); err != nil {
		return uierr.ForUI(err)
	}
	b.adminLog("Role deleted", map[string]any{"role": id})
	return nil
}

// Permissions lists every permission id with its custom display name ("" = built-in name).
func (b *Bridge) Permissions() ([]auth.PermissionInfo, error) {
	p, err := b.app.Auth.PermissionLabels(context.Background())
	return p, uierr.ForUI(err)
}

func (b *Bridge) SetPermissionLabel(id, name string) error {
	return uierr.ForUI(b.app.Auth.SetPermissionLabel(context.Background(), id, name))
}

// Volumes lists drives, volumes and mounted partitions for the location picker.
func (b *Bridge) Volumes() []fsx.Volume { return fsx.Volumes() }

// PickFolder opens the native folder chooser; "" when cancelled.
func (b *Bridge) PickFolder(title string) (string, error) {
	p, err := runtime.OpenDirectoryDialog(b.ctx, runtime.OpenDialogOptions{Title: title, CanCreateDirectories: false})
	return p, uierr.ForUI(err)
}

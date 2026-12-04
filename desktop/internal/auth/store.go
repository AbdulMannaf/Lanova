package auth

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"

	"lanova/desktop/internal/db"
)

// Service is the user/role/session store. Safe for concurrent use. Every query
// is neutral SQL rewritten by the database dialect (see internal/db).
type Service struct{ db *db.DB }

func NewService(d *db.DB) *Service { return &Service{db: d} }

// Role is a named set of permissions.
type Role struct {
	ID          int64    `json:"id"`
	Slug        string   `json:"slug"`
	Name        string   `json:"name"`
	Description string   `json:"description"`
	Builtin     bool     `json:"builtin"`
	Permissions []string `json:"permissions"`
}

// Scope is a location a user may access. Kind "all" = every drive/volume.
type Scope struct {
	Kind string `json:"kind"` // "all" | "path"
	Path string `json:"path,omitempty"`
}

// User with effective roles, permissions and scopes.
type User struct {
	ID          int64  `json:"id"`
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
	Enabled     bool   `json:"enabled"`
	IsRoot      bool   `json:"isRoot"`
	// AllPermissions grants every permission (current and future) regardless of roles.
	AllPermissions bool      `json:"allPermissions"`
	CreatedAt      time.Time `json:"createdAt"`
	Roles          []Role    `json:"roles"`
	Scopes         []Scope   `json:"scopes"`
	perms          map[string]bool
}

// Can reports whether the user has a permission. Root always can.
func (u *User) Can(p string) bool { return u.IsRoot || u.AllPermissions || u.perms[p] }

// Permissions returns the sorted effective permission ids.
func (u *User) Permissions() []string {
	if u.IsRoot || u.AllPermissions {
		return append([]string(nil), AllPermissions...)
	}
	var out []string
	for _, p := range AllPermissions {
		if u.perms[p] {
			out = append(out, p)
		}
	}
	return out
}

// AllAccess reports whether the user may access every drive/volume.
func (u *User) AllAccess() bool {
	if u.IsRoot {
		return true
	}
	return slices.ContainsFunc(u.Scopes, func(s Scope) bool { return s.Kind == "all" })
}

// AccessLevel summarises permissions for the UI: read-write, read-only or none.
func (u *User) AccessLevel() string {
	if !u.Can(PermBrowse) {
		return "none"
	}
	for _, p := range writePermissions {
		if u.Can(p) {
			return "read-write"
		}
	}
	return "read-only"
}

// Name is the display name, falling back to the username.
func (u *User) Name() string {
	if u.DisplayName != "" {
		return u.DisplayName
	}
	return u.Username
}

func now() string { return time.Now().UTC().Format(time.RFC3339Nano) }

// ErrNotFound / ErrExists / ErrRootProtected are returned by admin operations.
var (
	ErrNotFound      = errors.New("not found")
	ErrExists        = errors.New("already exists")
	ErrRootProtected = errors.New("the root account cannot be deleted, disabled or restricted")
)

// Seed creates the built-in roles and, on a fresh database, the default
// administrator root/root with every permission and access to every drive.
func (s *Service) Seed(ctx context.Context) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback() //nolint:errcheck
	for _, r := range builtinRoles {
		var id int64
		err := tx.QueryRowContext(ctx, `SELECT id FROM roles WHERE slug = ?`, r.Slug).Scan(&id)
		if err == nil {
			continue // exists: keep the administrator's changes
		} else if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		id, err = db.InsertID(ctx, tx, `INSERT INTO roles (slug, name, description, builtin, created_at) VALUES (?, ?, ?, 1, ?)`, r.Slug, r.Name, r.Description, now())
		if err != nil {
			return err
		}
		{
			for _, p := range r.Perms {
				if _, err := tx.ExecContext(ctx, `INSERT INTO role_permissions (role_id, permission) VALUES (?, ?)`, id, p); err != nil {
					return err
				}
			}
		}
	}
	var n int
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM users`).Scan(&n); err != nil {
		return err
	}
	if n == 0 {
		hash, err := HashPassword("root")
		if err != nil {
			return err
		}
		uid, err := db.InsertID(ctx, tx, `INSERT INTO users (username, display_name, password_hash, enabled, is_root, created_at, updated_at) VALUES ('root', 'Administrator', ?, 1, 1, ?, ?)`, hash, now(), now())
		if err != nil {
			return err
		}
		var adminRole int64
		if err := tx.QueryRowContext(ctx, `SELECT id FROM roles WHERE slug = 'administrator'`).Scan(&adminRole); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)`, uid, adminRole); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO user_scopes (user_id, kind, path) VALUES (?, 'all', '')`, uid); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// UsesDefaultPassword reports whether root still has the default password.
func (s *Service) UsesDefaultPassword(ctx context.Context) bool {
	var hash string
	if err := s.db.QueryRowContext(ctx, `SELECT password_hash FROM users WHERE is_root = 1 AND lower(username) = 'root'`).Scan(&hash); err != nil {
		return false
	}
	return VerifyPassword(hash, "root")
}

// GetUser loads a user with roles, permissions and scopes.
func (s *Service) GetUser(ctx context.Context, id int64) (*User, error) {
	u := &User{perms: map[string]bool{}}
	var created string
	err := s.db.QueryRowContext(ctx, `SELECT id, username, display_name, enabled, is_root, all_permissions, created_at FROM users WHERE id = ?`, id).
		Scan(&u.ID, &u.Username, &u.DisplayName, &u.Enabled, &u.IsRoot, &u.AllPermissions, &created)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	} else if err != nil {
		return nil, err
	}
	u.CreatedAt, _ = time.Parse(time.RFC3339Nano, created)
	roles, err := s.userRoles(ctx, id)
	if err != nil {
		return nil, err
	}
	u.Roles = roles
	for _, r := range roles {
		for _, p := range r.Permissions {
			u.perms[p] = true
		}
	}
	rows, err := s.db.QueryContext(ctx, `SELECT kind, path FROM user_scopes WHERE user_id = ? ORDER BY path`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var sc Scope
		if err := rows.Scan(&sc.Kind, &sc.Path); err != nil {
			return nil, err
		}
		u.Scopes = append(u.Scopes, sc)
	}
	if u.IsRoot && !u.AllAccess() {
		u.Scopes = append(u.Scopes, Scope{Kind: "all"})
	}
	return u, rows.Err()
}

func (s *Service) userRoles(ctx context.Context, uid int64) ([]Role, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT r.id, r.slug, r.name, r.description, r.builtin FROM roles r JOIN user_roles ur ON ur.role_id = r.id WHERE ur.user_id = ? ORDER BY r.name`, uid)
	if err != nil {
		return nil, err
	}
	var roles []Role
	for rows.Next() {
		var r Role
		if err := rows.Scan(&r.ID, &r.Slug, &r.Name, &r.Description, &r.Builtin); err != nil {
			rows.Close()
			return nil, err
		}
		roles = append(roles, r)
	}
	rows.Close()
	for i := range roles {
		if roles[i].Permissions, err = s.rolePerms(ctx, roles[i].ID); err != nil {
			return nil, err
		}
	}
	return roles, nil
}

func (s *Service) rolePerms(ctx context.Context, roleID int64) ([]string, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT permission FROM role_permissions WHERE role_id = ?`, roleID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var p string
		if err := rows.Scan(&p); err != nil {
			return nil, err
		}
		if isKnownPermission(p) {
			out = append(out, p)
		}
	}
	sort.Strings(out)
	return out, rows.Err()
}

// ListUsers returns every user with roles and scopes.
func (s *Service) ListUsers(ctx context.Context) ([]*User, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id FROM users ORDER BY is_root DESC, username`)
	if err != nil {
		return nil, err
	}
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return nil, err
		}
		ids = append(ids, id)
	}
	rows.Close()
	out := make([]*User, 0, len(ids))
	for _, id := range ids {
		u, err := s.GetUser(ctx, id)
		if err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, nil
}

// ListRoles returns every role with its permissions.
func (s *Service) ListRoles(ctx context.Context) ([]Role, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, slug, name, description, builtin FROM roles ORDER BY builtin DESC, name`)
	if err != nil {
		return nil, err
	}
	var roles []Role
	for rows.Next() {
		var r Role
		if err := rows.Scan(&r.ID, &r.Slug, &r.Name, &r.Description, &r.Builtin); err != nil {
			rows.Close()
			return nil, err
		}
		roles = append(roles, r)
	}
	rows.Close()
	for i := range roles {
		if roles[i].Permissions, err = s.rolePerms(ctx, roles[i].ID); err != nil {
			return nil, err
		}
	}
	return roles, nil
}

func (s *Service) userID(ctx context.Context, username string) (id int64, isRoot bool, err error) {
	err = s.db.QueryRowContext(ctx, `SELECT id, is_root FROM users WHERE lower(username) = lower(?)`, username).Scan(&id, &isRoot)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, false, ErrNotFound
	}
	return id, isRoot, err
}

// CreateUser adds a user with the given role slugs (no scopes: no file access
// until scopes are added). allPerms grants every permission.
func (s *Service) CreateUser(ctx context.Context, username, displayName, password string, roleSlugs []string, allPerms ...bool) (int64, error) {
	username = strings.TrimSpace(username)
	if username == "" || strings.ContainsAny(username, " \t/\\:") {
		return 0, fmt.Errorf("invalid username %q", username)
	}
	if password == "" {
		return 0, ErrWeakPassword
	}
	if _, _, err := s.userID(ctx, username); err == nil {
		return 0, ErrExists
	}
	hash, err := HashPassword(password)
	if err != nil {
		return 0, err
	}
	all := len(allPerms) > 0 && allPerms[0]
	id, err := db.InsertID(ctx, s.db, `INSERT INTO users (username, display_name, password_hash, all_permissions, created_at, updated_at, password_changed_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, username, displayName, hash, all, now(), now(), now())
	if err != nil {
		if s.db.Dialect().IsUniqueViolation(err) {
			return 0, ErrExists
		}
		return 0, err
	}
	return id, s.SetRoles(ctx, username, roleSlugs)
}

// SetPassword changes a password and revokes the user's other sessions.
func (s *Service) SetPassword(ctx context.Context, username, password string) error {
	if password == "" {
		return ErrWeakPassword
	}
	id, _, err := s.userID(ctx, username)
	if err != nil {
		return err
	}
	hash, err := HashPassword(password)
	if err != nil {
		return err
	}
	if _, err := s.db.ExecContext(ctx, `UPDATE users SET password_hash = ?, updated_at = ?, password_changed_at = ? WHERE id = ?`, hash, now(), now(), id); err != nil {
		return err
	}
	return s.RevokeUserSessions(ctx, id)
}

// SetEnabled enables or disables a user. Disabling revokes sessions.
func (s *Service) SetEnabled(ctx context.Context, username string, enabled bool) error {
	id, isRoot, err := s.userID(ctx, username)
	if err != nil {
		return err
	}
	if isRoot && !enabled {
		return ErrRootProtected
	}
	if _, err := s.db.ExecContext(ctx, `UPDATE users SET enabled = ?, updated_at = ? WHERE id = ?`, enabled, now(), id); err != nil {
		return err
	}
	if !enabled {
		return s.RevokeUserSessions(ctx, id)
	}
	return nil
}

// SetRoles replaces a user's roles.
func (s *Service) SetRoles(ctx context.Context, username string, slugs []string) error {
	id, _, err := s.userID(ctx, username)
	if err != nil {
		return err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback() //nolint:errcheck
	if _, err := tx.ExecContext(ctx, `DELETE FROM user_roles WHERE user_id = ?`, id); err != nil {
		return err
	}
	for _, slug := range slugs {
		var rid int64
		if err := tx.QueryRowContext(ctx, `SELECT id FROM roles WHERE slug = ?`, slug).Scan(&rid); errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("unknown role %q", slug)
		} else if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, tx.Dialect().InsertIgnore("user_roles", []string{"user_id", "role_id"}, []string{"user_id", "role_id"}), id, rid); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// AddScope grants access to every drive ("all") or to a folder/drive path.
func (s *Service) AddScope(ctx context.Context, username string, sc Scope) error {
	id, _, err := s.userID(ctx, username)
	if err != nil {
		return err
	}
	switch sc.Kind {
	case "all":
		sc.Path = ""
	case "path":
		if !filepath.IsAbs(sc.Path) {
			return fmt.Errorf("scope path must be absolute: %q", sc.Path)
		}
		sc.Path = filepath.Clean(sc.Path)
	default:
		return fmt.Errorf("unknown scope kind %q", sc.Kind)
	}
	_, err = s.db.ExecContext(ctx, s.db.Dialect().InsertIgnore("user_scopes", []string{"user_id", "kind", "path"}, []string{"user_id", "kind", "path"}), id, sc.Kind, sc.Path)
	return err
}

// ClearScopes removes every accessible location of a (non-root) user.
func (s *Service) ClearScopes(ctx context.Context, username string) error {
	id, isRoot, err := s.userID(ctx, username)
	if err != nil {
		return err
	}
	if isRoot {
		return ErrRootProtected
	}
	_, err = s.db.ExecContext(ctx, `DELETE FROM user_scopes WHERE user_id = ?`, id)
	return err
}

// DeleteUser removes a (non-root) user and their sessions.
func (s *Service) DeleteUser(ctx context.Context, username string) error {
	id, isRoot, err := s.userID(ctx, username)
	if err != nil {
		return err
	}
	if isRoot {
		return ErrRootProtected
	}
	_, err = s.db.ExecContext(ctx, `DELETE FROM users WHERE id = ?`, id)
	return err
}

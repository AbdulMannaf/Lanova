package auth

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"unicode"

	"lanova/desktop/internal/db"
)

// Administration used by the desktop app (never exposed through the web API).

// UserInput is everything the desktop "create / edit user" form saves at once.
type UserInput struct {
	Username       string  `json:"username"`
	DisplayName    string  `json:"displayName"`
	Password       string  `json:"password"` // required on create; empty = unchanged on edit
	Enabled        bool    `json:"enabled"`
	AllPermissions bool    `json:"allPermissions"`
	RoleIDs        []int64 `json:"roleIds"`
	Scopes         []Scope `json:"scopes"` // {kind:"all"} and/or {kind:"path", path:<drive or folder>}
}

// ErrInvalid reports a bad field (Field is a stable key for translation).
type ErrInvalid struct{ Field, Message string }

func (e *ErrInvalid) Error() string { return e.Message }

func validUsername(u string) error {
	if u == "" || len(u) > 64 {
		return &ErrInvalid{"username", "username must be 1–64 characters"}
	}
	for _, r := range u {
		if unicode.IsSpace(r) || strings.ContainsRune(`/\:*?"<>|`, r) || r < 32 {
			return &ErrInvalid{"username", "username cannot contain spaces or / \\ : * ? \" < > |"}
		}
	}
	return nil
}

func cleanScopes(in []Scope) ([]Scope, error) {
	seen := map[string]bool{}
	var out []Scope
	for _, s := range in {
		switch s.Kind {
		case "all":
			s.Path = ""
		case "path":
			if !filepath.IsAbs(s.Path) {
				return nil, &ErrInvalid{"scopes", fmt.Sprintf("location must be a full path: %q", s.Path)}
			}
			s.Path = filepath.Clean(s.Path)
		default:
			return nil, &ErrInvalid{"scopes", "unknown location type"}
		}
		k := s.Kind + "|" + strings.ToLower(s.Path)
		if !seen[k] {
			seen[k] = true
			out = append(out, s)
		}
	}
	return out, nil
}

// SaveUser creates (id 0) or updates a user with roles and accessible
// locations in one transaction. Root keeps all access and can't be disabled.
func (s *Service) SaveUser(ctx context.Context, id int64, in UserInput) (int64, error) {
	in.Username = strings.TrimSpace(in.Username)
	if err := validUsername(in.Username); err != nil {
		return 0, err
	}
	scopes, err := cleanScopes(in.Scopes)
	if err != nil {
		return 0, err
	}
	var isRoot bool
	if id > 0 {
		if err := s.db.QueryRowContext(ctx, `SELECT is_root FROM users WHERE id = ?`, id).Scan(&isRoot); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return 0, ErrNotFound
			}
			return 0, err
		}
	} else if in.Password == "" {
		return 0, &ErrInvalid{"password", "a password is required"}
	}
	var other int64
	err = s.db.QueryRowContext(ctx, `SELECT id FROM users WHERE lower(username) = lower(?)`, in.Username).Scan(&other)
	if err == nil && other != id {
		return 0, ErrExists
	}
	if isRoot {
		in.Enabled = true // the built-in administrator always keeps full access
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback() //nolint:errcheck
	if id == 0 {
		hash, err := HashPassword(in.Password)
		if err != nil {
			return 0, err
		}
		id, err = db.InsertID(ctx, tx, `INSERT INTO users (username, display_name, password_hash, enabled, all_permissions, created_at, updated_at, password_changed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			in.Username, in.DisplayName, hash, in.Enabled, in.AllPermissions, now(), now(), now())
		if err != nil {
			if tx.Dialect().IsUniqueViolation(err) {
				return 0, ErrExists
			}
			return 0, err
		}
	} else {
		if _, err := tx.ExecContext(ctx, `UPDATE users SET username = ?, display_name = ?, enabled = ?, all_permissions = ?, updated_at = ? WHERE id = ?`,
			in.Username, in.DisplayName, in.Enabled, in.AllPermissions, now(), id); err != nil {
			if tx.Dialect().IsUniqueViolation(err) {
				return 0, ErrExists
			}
			return 0, err
		}
		if in.Password != "" {
			hash, err := HashPassword(in.Password)
			if err != nil {
				return 0, err
			}
			if _, err := tx.ExecContext(ctx, `UPDATE users SET password_hash = ?, password_changed_at = ? WHERE id = ?`, hash, now(), id); err != nil {
				return 0, err
			}
		}
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM user_roles WHERE user_id = ?`, id); err != nil {
		return 0, err
	}
	for _, rid := range in.RoleIDs {
		if _, err := tx.ExecContext(ctx, `INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)`, id, rid); err != nil {
			return 0, fmt.Errorf("assign role %d: %w", rid, err)
		}
	}
	if !isRoot { // root always has every drive
		if _, err := tx.ExecContext(ctx, `DELETE FROM user_scopes WHERE user_id = ?`, id); err != nil {
			return 0, err
		}
		for _, sc := range scopes {
			if _, err := tx.ExecContext(ctx, `INSERT INTO user_scopes (user_id, kind, path) VALUES (?, ?, ?)`, id, sc.Kind, sc.Path); err != nil {
				return 0, err
			}
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	if !in.Enabled || in.Password != "" {
		_ = s.RevokeUserSessions(ctx, id) // disabled or password reset: sign out everywhere
	}
	return id, nil
}

// DeleteUserID deletes a non-root user.
func (s *Service) DeleteUserID(ctx context.Context, id int64) error {
	var isRoot bool
	if err := s.db.QueryRowContext(ctx, `SELECT is_root FROM users WHERE id = ?`, id).Scan(&isRoot); err != nil {
		return ErrNotFound
	}
	if isRoot {
		return ErrRootProtected
	}
	_, err := s.db.ExecContext(ctx, `DELETE FROM users WHERE id = ?`, id)
	return err
}

// RoleInput is the desktop "create / edit role" form.
type RoleInput struct {
	Name        string   `json:"name"`
	Description string   `json:"description"`
	Permissions []string `json:"permissions"`
}

// SaveRole creates (id 0) or updates a role. The slug (stable id) is generated
// once and never shown. The built-in Administrator always keeps every permission.
func (s *Service) SaveRole(ctx context.Context, id int64, in RoleInput) (int64, error) {
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || len([]rune(in.Name)) > 60 {
		return 0, &ErrInvalid{"name", "role name must be 1–60 characters"}
	}
	for _, p := range in.Permissions {
		if !isKnownPermission(p) {
			return 0, &ErrInvalid{"permissions", "unknown permission " + p}
		}
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback() //nolint:errcheck
	slug := ""
	if id == 0 {
		b := make([]byte, 4)
		_, _ = rand.Read(b)
		slug = "role-" + hex.EncodeToString(b)
		id, err = db.InsertID(ctx, tx, `INSERT INTO roles (slug, name, description, builtin, created_at) VALUES (?, ?, ?, 0, ?)`, slug, in.Name, in.Description, now())
		if err != nil {
			return 0, err
		}
	} else {
		if err := tx.QueryRowContext(ctx, `SELECT slug FROM roles WHERE id = ?`, id).Scan(&slug); err != nil {
			return 0, ErrNotFound
		}
		if _, err := tx.ExecContext(ctx, `UPDATE roles SET name = ?, description = ? WHERE id = ?`, in.Name, in.Description, id); err != nil {
			return 0, err
		}
	}
	perms := in.Permissions
	if slug == "administrator" {
		perms = AllPermissions
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM role_permissions WHERE role_id = ?`, id); err != nil {
		return 0, err
	}
	for _, p := range perms {
		if _, err := tx.ExecContext(ctx, `INSERT INTO role_permissions (role_id, permission) VALUES (?, ?)`, id, p); err != nil {
			return 0, err
		}
	}
	return id, tx.Commit()
}

// ErrBuiltinRole: built-in roles can be renamed but not deleted.
var ErrBuiltinRole = errors.New("built-in roles cannot be deleted")

// DeleteRole removes a custom role (users simply lose it).
func (s *Service) DeleteRole(ctx context.Context, id int64) error {
	var builtin bool
	if err := s.db.QueryRowContext(ctx, `SELECT builtin FROM roles WHERE id = ?`, id).Scan(&builtin); err != nil {
		return ErrNotFound
	}
	if builtin {
		return ErrBuiltinRole
	}
	_, err := s.db.ExecContext(ctx, `DELETE FROM roles WHERE id = ?`, id)
	return err
}

// PermissionInfo is a permission with its administrator-defined display name
// ("" = use the translated built-in name).
type PermissionInfo struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// Permissions lists every permission with custom display names.
func (s *Service) PermissionLabels(ctx context.Context) ([]PermissionInfo, error) {
	labels := map[string]string{}
	rows, err := s.db.QueryContext(ctx, `SELECT permission, name FROM permission_labels`)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var p, n string
		if err := rows.Scan(&p, &n); err != nil {
			rows.Close()
			return nil, err
		}
		labels[p] = n
	}
	rows.Close()
	out := make([]PermissionInfo, 0, len(AllPermissions))
	for _, p := range AllPermissions {
		out = append(out, PermissionInfo{ID: p, Name: labels[p]})
	}
	return out, nil
}

// SetPermissionLabel sets (or with "" clears) a permission's display name.
func (s *Service) SetPermissionLabel(ctx context.Context, perm, name string) error {
	if !isKnownPermission(perm) {
		return &ErrInvalid{"permission", "unknown permission"}
	}
	name = strings.TrimSpace(name)
	if name == "" {
		_, err := s.db.ExecContext(ctx, `DELETE FROM permission_labels WHERE permission = ?`, perm)
		return err
	}
	_, err := s.db.ExecContext(ctx, s.db.Dialect().Upsert("permission_labels", []string{"permission", "name"}, []string{"permission"}), perm, name)
	return err
}

// ---------- self-service (web profile page) ----------

// UpdateProfile changes the caller's display name.
func (s *Service) UpdateProfile(ctx context.Context, id int64, displayName string) error {
	displayName = strings.TrimSpace(displayName)
	if len([]rune(displayName)) > 80 {
		return &ErrInvalid{"displayName", "display name must be at most 80 characters"}
	}
	_, err := s.db.ExecContext(ctx, `UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?`, displayName, now(), id)
	return err
}

// ErrWrongPassword: the current password did not match.
var ErrWrongPassword = errors.New("the current password is not correct")

// ChangeOwnPassword verifies the current password, sets the new one and signs
// out every other session (the caller's session keepSession stays valid).
func (s *Service) ChangeOwnPassword(ctx context.Context, id int64, current, next string, keepSession int64) error {
	if next == "" {
		return ErrWeakPassword
	}
	var hash string
	if err := s.db.QueryRowContext(ctx, `SELECT password_hash FROM users WHERE id = ?`, id).Scan(&hash); err != nil {
		return ErrNotFound
	}
	if !VerifyPassword(hash, current) {
		return ErrWrongPassword
	}
	nh, err := HashPassword(next)
	if err != nil {
		return err
	}
	if _, err := s.db.ExecContext(ctx, `UPDATE users SET password_hash = ?, password_changed_at = ?, updated_at = ? WHERE id = ?`, nh, now(), now(), id); err != nil {
		return err
	}
	_, err = s.db.ExecContext(ctx, `UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND id <> ? AND revoked_at IS NULL`, now(), id, keepSession)
	return err
}

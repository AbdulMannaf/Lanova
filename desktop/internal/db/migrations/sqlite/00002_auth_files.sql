-- +goose Up
-- Users. Passwords are Argon2id hashes; is_root marks the built-in administrator.
CREATE TABLE users (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    username            TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    display_name        TEXT    NOT NULL DEFAULT '',
    password_hash       TEXT    NOT NULL,
    enabled             INTEGER NOT NULL DEFAULT 1,
    is_root             INTEGER NOT NULL DEFAULT 0,
    created_at          TEXT    NOT NULL,
    updated_at          TEXT    NOT NULL,
    password_changed_at TEXT
);

-- Roles have a stable slug (never shown) and an editable display name.
CREATE TABLE roles (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    slug        TEXT    NOT NULL UNIQUE,
    name        TEXT    NOT NULL,
    description TEXT    NOT NULL DEFAULT '',
    builtin     INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL
);

CREATE TABLE role_permissions (
    role_id    INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    permission TEXT    NOT NULL,
    PRIMARY KEY (role_id, permission)
);

CREATE TABLE user_roles (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, role_id)
);

-- Accessible locations: kind 'all' (every drive/volume) or 'path' (a drive root or folder).
CREATE TABLE user_scopes (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind    TEXT    NOT NULL CHECK (kind IN ('all', 'path')),
    path    TEXT    NOT NULL DEFAULT '',
    UNIQUE (user_id, kind, path)
);

-- Sessions: only the SHA-256 of the token is stored.
CREATE TABLE sessions (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    token_hash   TEXT    NOT NULL UNIQUE,
    csrf_token   TEXT    NOT NULL,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    ip           TEXT    NOT NULL DEFAULT '',
    user_agent   TEXT    NOT NULL DEFAULT '',
    created_at   TEXT    NOT NULL,
    last_seen_at TEXT    NOT NULL,
    expires_at   TEXT    NOT NULL,
    revoked_at   TEXT
);
CREATE INDEX sessions_user ON sessions (user_id);

-- Failed-login throttling per (username, ip).
CREATE TABLE login_attempts (
    key          TEXT PRIMARY KEY,
    failures     INTEGER NOT NULL DEFAULT 0,
    last_failure TEXT    NOT NULL,
    locked_until TEXT
);

-- Blocked client IPs (Devices page).
CREATE TABLE blocked_ips (
    ip         TEXT PRIMARY KEY,
    blocked_at TEXT NOT NULL
);

CREATE TABLE stars (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    path    TEXT    NOT NULL,
    PRIMARY KEY (user_id, path)
);

-- Application-managed trash: items moved to trash_path, restorable to original_path.
CREATE TABLE trash (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id       INTEGER REFERENCES users(id) ON DELETE SET NULL,
    original_path TEXT    NOT NULL,
    trash_path    TEXT    NOT NULL,
    name          TEXT    NOT NULL,
    is_dir        INTEGER NOT NULL,
    size          INTEGER NOT NULL DEFAULT 0,
    deleted_at    TEXT    NOT NULL
);

ALTER TABLE activity ADD COLUMN item_path TEXT NOT NULL DEFAULT '';
ALTER TABLE activity ADD COLUMN item_is_dir INTEGER NOT NULL DEFAULT 0;
ALTER TABLE activity ADD COLUMN ip TEXT NOT NULL DEFAULT '';

-- +goose Down
DROP TABLE trash;
DROP TABLE stars;
DROP TABLE blocked_ips;
DROP TABLE login_attempts;
DROP TABLE sessions;
DROP TABLE user_scopes;
DROP TABLE user_roles;
DROP TABLE role_permissions;
DROP TABLE roles;
DROP TABLE users;

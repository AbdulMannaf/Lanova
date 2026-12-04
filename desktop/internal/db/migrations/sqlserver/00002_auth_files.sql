-- +goose Up
-- SQL Server equivalent of migrations/sqlite/00002_auth_files.sql.
-- Usernames compare case-insensitively; paths compare exactly (BIN2), like
-- SQLite. Indexed paths are limited by the 1700-byte key size: stars 840 and
-- accessible locations 800 characters.
CREATE TABLE users (
    id                  BIGINT        IDENTITY(1,1) PRIMARY KEY,
    username            NVARCHAR(191) COLLATE Latin1_General_100_CI_AS NOT NULL CONSTRAINT uq_users_username UNIQUE,
    display_name        NVARCHAR(255) NOT NULL CONSTRAINT df_users_display_name DEFAULT '',
    password_hash       NVARCHAR(255) NOT NULL,
    enabled             SMALLINT      NOT NULL CONSTRAINT df_users_enabled DEFAULT 1,
    is_root             SMALLINT      NOT NULL CONSTRAINT df_users_is_root DEFAULT 0,
    created_at          NVARCHAR(40)  NOT NULL,
    updated_at          NVARCHAR(40)  NOT NULL,
    password_changed_at NVARCHAR(40)
);

CREATE TABLE roles (
    id          BIGINT        IDENTITY(1,1) PRIMARY KEY,
    slug        NVARCHAR(100) NOT NULL CONSTRAINT uq_roles_slug UNIQUE,
    name        NVARCHAR(255) NOT NULL,
    description NVARCHAR(MAX) NOT NULL CONSTRAINT df_roles_description DEFAULT '',
    builtin     SMALLINT      NOT NULL CONSTRAINT df_roles_builtin DEFAULT 0,
    created_at  NVARCHAR(40)  NOT NULL
);

CREATE TABLE role_permissions (
    role_id    BIGINT        NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    permission NVARCHAR(100) NOT NULL,
    PRIMARY KEY (role_id, permission)
);

CREATE TABLE user_roles (
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role_id BIGINT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, role_id)
);

CREATE TABLE user_scopes (
    id      BIGINT        IDENTITY(1,1) PRIMARY KEY,
    user_id BIGINT        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind    NVARCHAR(8)   NOT NULL CHECK (kind IN ('all', 'path')),
    path    NVARCHAR(800) COLLATE Latin1_General_100_BIN2 NOT NULL CONSTRAINT df_user_scopes_path DEFAULT '',
    CONSTRAINT uq_user_scopes UNIQUE (user_id, kind, path)
);

CREATE TABLE sessions (
    id           BIGINT        IDENTITY(1,1) PRIMARY KEY,
    token_hash   NVARCHAR(64)  NOT NULL CONSTRAINT uq_sessions_token UNIQUE,
    csrf_token   NVARCHAR(64)  NOT NULL,
    user_id      BIGINT        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    ip           NVARCHAR(64)  NOT NULL CONSTRAINT df_sessions_ip DEFAULT '',
    user_agent   NVARCHAR(512) NOT NULL CONSTRAINT df_sessions_user_agent DEFAULT '',
    created_at   NVARCHAR(40)  NOT NULL,
    last_seen_at NVARCHAR(40)  NOT NULL,
    expires_at   NVARCHAR(40)  NOT NULL,
    revoked_at   NVARCHAR(40)
);
CREATE INDEX sessions_user ON sessions (user_id);

CREATE TABLE login_attempts (
    [key]        NVARCHAR(191) NOT NULL PRIMARY KEY,
    failures     INT           NOT NULL CONSTRAINT df_login_attempts_failures DEFAULT 0,
    last_failure NVARCHAR(40)  NOT NULL,
    locked_until NVARCHAR(40)
);

CREATE TABLE blocked_ips (
    ip         NVARCHAR(64) NOT NULL PRIMARY KEY,
    blocked_at NVARCHAR(40) NOT NULL
);

CREATE TABLE stars (
    user_id BIGINT        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    path    NVARCHAR(840) COLLATE Latin1_General_100_BIN2 NOT NULL,
    CONSTRAINT pk_stars PRIMARY KEY NONCLUSTERED (user_id, path)
);

CREATE TABLE trash (
    id            BIGINT        IDENTITY(1,1) PRIMARY KEY,
    user_id       BIGINT        REFERENCES users(id) ON DELETE SET NULL,
    original_path NVARCHAR(MAX) NOT NULL,
    trash_path    NVARCHAR(MAX) NOT NULL,
    name          NVARCHAR(MAX) NOT NULL,
    is_dir        SMALLINT      NOT NULL,
    size          BIGINT        NOT NULL CONSTRAINT df_trash_size DEFAULT 0,
    deleted_at    NVARCHAR(40)  NOT NULL
);

ALTER TABLE activity ADD item_path NVARCHAR(MAX) NOT NULL CONSTRAINT df_activity_item_path DEFAULT '';
ALTER TABLE activity ADD item_is_dir SMALLINT NOT NULL CONSTRAINT df_activity_item_is_dir DEFAULT 0;
ALTER TABLE activity ADD ip NVARCHAR(64) NOT NULL CONSTRAINT df_activity_ip DEFAULT '';

-- +goose Down
ALTER TABLE activity DROP CONSTRAINT df_activity_ip, df_activity_item_is_dir, df_activity_item_path;
ALTER TABLE activity DROP COLUMN ip, item_is_dir, item_path;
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

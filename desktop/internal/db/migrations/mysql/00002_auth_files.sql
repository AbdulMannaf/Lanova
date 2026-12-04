-- +goose Up
-- MySQL / MariaDB equivalent of migrations/sqlite/00002_auth_files.sql.
-- Indexed paths are limited by the InnoDB key size (3072 bytes): stars 760
-- and accessible locations 700 characters.
CREATE TABLE users (
    id                  BIGINT       NOT NULL AUTO_INCREMENT PRIMARY KEY,
    username            VARCHAR(191) COLLATE utf8mb4_unicode_ci NOT NULL UNIQUE, -- case-insensitive
    display_name        VARCHAR(255) NOT NULL DEFAULT '',
    password_hash       VARCHAR(255) NOT NULL,
    enabled             SMALLINT     NOT NULL DEFAULT 1,
    is_root             SMALLINT     NOT NULL DEFAULT 0,
    created_at          VARCHAR(40)  NOT NULL,
    updated_at          VARCHAR(40)  NOT NULL,
    password_changed_at VARCHAR(40)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE roles (
    id          BIGINT       NOT NULL AUTO_INCREMENT PRIMARY KEY,
    slug        VARCHAR(100) NOT NULL UNIQUE,
    name        VARCHAR(255) NOT NULL,
    description TEXT         NOT NULL,
    builtin     SMALLINT     NOT NULL DEFAULT 0,
    created_at  VARCHAR(40)  NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE role_permissions (
    role_id    BIGINT       NOT NULL,
    permission VARCHAR(100) NOT NULL,
    PRIMARY KEY (role_id, permission),
    FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE user_roles (
    user_id BIGINT NOT NULL,
    role_id BIGINT NOT NULL,
    PRIMARY KEY (user_id, role_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE user_scopes (
    id      BIGINT       NOT NULL AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT       NOT NULL,
    kind    VARCHAR(8)   NOT NULL CHECK (kind IN ('all', 'path')),
    path    VARCHAR(700) NOT NULL DEFAULT '',
    UNIQUE (user_id, kind, path),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE sessions (
    id           BIGINT       NOT NULL AUTO_INCREMENT PRIMARY KEY,
    token_hash   VARCHAR(64)  NOT NULL UNIQUE,
    csrf_token   VARCHAR(64)  NOT NULL,
    user_id      BIGINT       NOT NULL,
    ip           VARCHAR(64)  NOT NULL DEFAULT '',
    user_agent   VARCHAR(512) NOT NULL DEFAULT '',
    created_at   VARCHAR(40)  NOT NULL,
    last_seen_at VARCHAR(40)  NOT NULL,
    expires_at   VARCHAR(40)  NOT NULL,
    revoked_at   VARCHAR(40),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE INDEX sessions_user ON sessions (user_id);

CREATE TABLE login_attempts (
    `key`        VARCHAR(191) NOT NULL PRIMARY KEY,
    failures     INT          NOT NULL DEFAULT 0,
    last_failure VARCHAR(40)  NOT NULL,
    locked_until VARCHAR(40)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE blocked_ips (
    ip         VARCHAR(64) NOT NULL PRIMARY KEY,
    blocked_at VARCHAR(40) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE stars (
    user_id BIGINT       NOT NULL,
    path    VARCHAR(760) NOT NULL,
    PRIMARY KEY (user_id, path),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE trash (
    id            BIGINT      NOT NULL AUTO_INCREMENT PRIMARY KEY,
    user_id       BIGINT,
    original_path TEXT        NOT NULL,
    trash_path    TEXT        NOT NULL,
    name          TEXT        NOT NULL,
    is_dir        SMALLINT    NOT NULL,
    size          BIGINT      NOT NULL DEFAULT 0,
    deleted_at    VARCHAR(40) NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

ALTER TABLE activity ADD COLUMN item_path TEXT NOT NULL;
ALTER TABLE activity ADD COLUMN item_is_dir SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE activity ADD COLUMN ip VARCHAR(64) NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE activity DROP COLUMN ip;
ALTER TABLE activity DROP COLUMN item_is_dir;
ALTER TABLE activity DROP COLUMN item_path;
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

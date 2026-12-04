-- +goose Up
-- MySQL / MariaDB equivalent of migrations/sqlite/00003_user_admin.sql.
ALTER TABLE users ADD COLUMN all_permissions SMALLINT NOT NULL DEFAULT 0;

CREATE TABLE permission_labels (
    permission VARCHAR(100) NOT NULL PRIMARY KEY,
    name       VARCHAR(255) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

-- +goose Down
DROP TABLE permission_labels;
ALTER TABLE users DROP COLUMN all_permissions;

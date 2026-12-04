-- +goose Up
-- PostgreSQL equivalent of migrations/sqlite/00003_user_admin.sql.
ALTER TABLE users ADD COLUMN all_permissions SMALLINT NOT NULL DEFAULT 0;

CREATE TABLE permission_labels (
    permission TEXT PRIMARY KEY,
    name       TEXT NOT NULL
);

-- +goose Down
DROP TABLE permission_labels;
ALTER TABLE users DROP COLUMN all_permissions;

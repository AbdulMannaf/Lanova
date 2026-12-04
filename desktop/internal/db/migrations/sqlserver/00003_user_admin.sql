-- +goose Up
-- SQL Server equivalent of migrations/sqlite/00003_user_admin.sql.
ALTER TABLE users ADD all_permissions SMALLINT NOT NULL CONSTRAINT df_users_all_permissions DEFAULT 0;

CREATE TABLE permission_labels (
    permission NVARCHAR(100) NOT NULL PRIMARY KEY,
    name       NVARCHAR(255) NOT NULL
);

-- +goose Down
DROP TABLE permission_labels;
ALTER TABLE users DROP CONSTRAINT df_users_all_permissions;
ALTER TABLE users DROP COLUMN all_permissions;

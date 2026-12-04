-- +goose Up
-- "All permissions" grants every current and future permission without a role.
ALTER TABLE users ADD COLUMN all_permissions INTEGER NOT NULL DEFAULT 0;

-- Administrator-defined display names for permission ids (empty = built-in name).
CREATE TABLE permission_labels (
    permission TEXT PRIMARY KEY,
    name       TEXT NOT NULL
);

-- +goose Down
DROP TABLE permission_labels;
ALTER TABLE users DROP COLUMN all_permissions;

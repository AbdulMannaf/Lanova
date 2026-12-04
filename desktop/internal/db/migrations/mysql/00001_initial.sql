-- +goose Up
-- MySQL / MariaDB equivalent of migrations/sqlite/00001_initial.sql.
-- Text compares byte-wise (utf8mb4_bin) like SQLite, except usernames.
-- Timestamps are RFC 3339 UTC text and booleans 0/1 integers on every engine.
-- TEXT columns cannot have literal defaults in MySQL; Lanova always writes them.
CREATE TABLE app_meta (
    `key` VARCHAR(191) NOT NULL PRIMARY KEY,
    value TEXT         NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE activity (
    id      BIGINT       NOT NULL AUTO_INCREMENT PRIMARY KEY,
    at      VARCHAR(40)  NOT NULL,
    type    VARCHAR(100) NOT NULL,
    user_id BIGINT,
    actor   VARCHAR(255) NOT NULL DEFAULT '',
    message TEXT         NOT NULL,
    details MEDIUMTEXT   NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE INDEX activity_at ON activity (at);
CREATE INDEX activity_type ON activity (type);

-- +goose Down
DROP TABLE activity;
DROP TABLE app_meta;

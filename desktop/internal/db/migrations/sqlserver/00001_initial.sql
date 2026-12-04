-- +goose Up
-- SQL Server equivalent of migrations/sqlite/00001_initial.sql.
-- Timestamps are RFC 3339 UTC text and booleans 0/1 integers on every engine.
CREATE TABLE app_meta (
    [key] NVARCHAR(191) NOT NULL PRIMARY KEY,
    value NVARCHAR(MAX) NOT NULL
);

CREATE TABLE activity (
    id      BIGINT        IDENTITY(1,1) PRIMARY KEY,
    at      NVARCHAR(40)  NOT NULL,
    type    NVARCHAR(100) NOT NULL,
    user_id BIGINT,
    actor   NVARCHAR(255) NOT NULL CONSTRAINT df_activity_actor DEFAULT '',
    message NVARCHAR(MAX) NOT NULL CONSTRAINT df_activity_message DEFAULT '',
    details NVARCHAR(MAX) NOT NULL CONSTRAINT df_activity_details DEFAULT '{}'
);
CREATE INDEX activity_at ON activity (at);
CREATE INDEX activity_type ON activity (type);

-- +goose Down
DROP TABLE activity;
DROP TABLE app_meta;

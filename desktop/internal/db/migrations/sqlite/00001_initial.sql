-- +goose Up
-- Key/value metadata (schema owner version, install id, last app version, ...).
CREATE TABLE app_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

-- Activity history: application, server, auth, file and admin events.
-- Never store passwords or tokens in message/details.
CREATE TABLE activity (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    at       TEXT    NOT NULL,              -- RFC 3339 UTC
    type     TEXT    NOT NULL,              -- stable identifier, e.g. app.start, server.start
    user_id  INTEGER,                       -- NULL for system events
    actor    TEXT    NOT NULL DEFAULT '',   -- display name at the time of the event
    message  TEXT    NOT NULL DEFAULT '',
    details  TEXT    NOT NULL DEFAULT '{}'  -- JSON
);
CREATE INDEX activity_at ON activity (at);
CREATE INDEX activity_type ON activity (type);

-- +goose Down
DROP TABLE activity;
DROP TABLE app_meta;

# Decision: multi-database support in the desktop host

Status: accepted. Scope: `desktop/internal/db` and everything that runs SQL.

## Decision

The desktop host stores its data (users, roles, permissions, sessions, login
throttling, blocked IPs, stars, trash index and activity history) in one of:

| `database.driver` | Engine | Go driver (pure Go, `CGO_ENABLED=0`) | Default port |
|---|---|---|---|
| `sqlite` (default) | SQLite 3 | `modernc.org/sqlite` | — |
| `postgres` | PostgreSQL 12+ | `github.com/jackc/pgx/v5/stdlib` | 5432 |
| `mysql` | MySQL 8.0.16+ | `github.com/go-sql-driver/mysql` | 3306 |
| `mariadb` | MariaDB 10.5+ | `github.com/go-sql-driver/mysql` | 3306 |
| `sqlserver` | SQL Server 2016+ | `github.com/microsoft/go-mssqldb` | 1433 |

SQLite stays the default and behaves exactly as before. MongoDB is **not**
supported (see the evaluation below).

## Architecture

```
auth / activity / files / api  ──neutral SQL──▶  db.DB / db.Tx  ──Dialect.Rebind──▶  database/sql driver
                                                   │
                                                   ├─ Dialect (per engine): placeholders, quoting, insert-ignore,
                                                   │  upsert, LIKE escaping, generated ids, identity insert/reset,
                                                   │  unique-violation classification
                                                   ├─ Driver registry: id, name, default port, DSN builder,
                                                   │  password-free location, goose dialect, migration set
                                                   ├─ migrations/<set>/ (goose, embedded): sqlite, postgres, mysql, sqlserver
                                                   ├─ schema.go: the table/column list in foreign-key order
                                                   ├─ portable.go: logical backup + verified restore
                                                   └─ copy.go: verified table-by-table copy between two databases
```

### Neutral SQL

Application code is written once. `db.DB` and `db.Tx` shadow `ExecContext`,
`QueryContext` and `QueryRowContext` of `database/sql` and pass every query
through `Dialect.Rebind`:

- `?` placeholders become `$1` (PostgreSQL) or `@p1` (SQL Server).
- `"double-quoted"` identifiers are re-quoted (`` `key` `` on MySQL, `[key]` on
  SQL Server). Use them for reserved words such as `"key"`.
- A trailing `LIMIT n` becomes `OFFSET 0 ROWS FETCH NEXT n ROWS ONLY` on SQL Server.
- Single-quoted literals are copied verbatim.
- `bool` arguments are bound as `0`/`1`.

Everything else goes through explicit dialect methods:

| Need | API |
|---|---|
| Insert, or nothing when the key exists | `Dialect().InsertIgnore(table, cols, keys)` (`ON CONFLICT DO NOTHING`, no-op `ON DUPLICATE KEY UPDATE`, `MERGE`) |
| Insert or update | `Dialect().Upsert(table, cols, keys)` |
| Generated id | `db.InsertID(ctx, q, "INSERT ... VALUES (...)", args...)`, which uses `LastInsertId` on SQLite and MySQL, `RETURNING id` on PostgreSQL and `OUTPUT INSERTED.id` on SQL Server |
| Prefix match | `path LIKE ? ESCAPE '!'` with `Dialect().LikePrefix(prefix)` |
| Unique violation | `Dialect().IsUniqueViolation(err)` |
| Case-insensitive username | `lower(username) = lower(?)`, plus a case-insensitive unique constraint in every migration set |
| Booleans in a select list | `CASE WHEN ... THEN 1 ELSE 0 END` (SQL Server has no boolean expressions there) |

Rules for new SQL: use only portable functions (`count`, `COALESCE`, `lower`, `CASE`),
do string manipulation in Go rather than with `||`, `substr` or `concat`, and
always `ORDER BY` before `LIMIT`.

### Stored formats

These formats are identical on every engine, so moving data is a straight copy:

- **Timestamps:** RFC 3339 UTC strings in text columns. They sort correctly as text.
- **Booleans:** `0`/`1` integers (`SMALLINT` on server databases).
- **JSON details:** text.
- **Ids:** 64-bit integers.

Text columns compare byte-wise like SQLite (`utf8mb4_bin` on MySQL, `BIN2` on the
SQL Server path columns), except usernames, which are case-insensitive everywhere.

Length limits on the server engines:

- **MySQL / MariaDB:** starred paths up to 760 characters, accessible locations up to 700 (InnoDB key size).
- **SQL Server:** starred paths up to 840 characters, accessible locations up to 800.
- **PostgreSQL and SQLite:** no limit.

### Migrations

`internal/db/migrations/<set>/` holds one goose migration set per engine family
(MariaDB uses the MySQL set). The sets use the **same version numbers** and
produce the same tables and columns, so the schema version means the same thing
everywhere. Backups and data migration rely on that.

The existing SQLite migrations are untouched, so existing databases upgrade as
before. A database whose schema version is newer than the build is refused
(`db.versionMismatch`).

### Transactions

Multi-statement writes run in one transaction on every engine:

- `Seed`, `SetRoles`, `SaveUser`, `SaveRole` and the star move use `BeginTx` or `db.InTx`.
- Restore and data migration each run in one transaction on the target, so a failure changes nothing.

### Backups

- **SQLite file backup:** `VACUUM INTO` writes a `.db` file. This is the default
  for `lanova db backup` on SQLite.
- **Portable backup** (every engine, SQLite too with `--portable`): a gzip'd JSON-lines file (`*.lanova.jsonl.gz`) containing:
  - a header: `format`, `formatVersion`, `schemaVersion`, `driver`, `created`;
  - for each table, in foreign-key order: a column list, one line per row and an end line with the row count;
  - a final `done` line.

Restoring a portable backup checks the header and the per-table counts. It
replaces every Lanova row in one transaction and verifies the row counts before
it commits. A backup with an older schema version restores into the columns it
has, and newer columns take their defaults. A newer one is refused. A Lanova
SQLite `.db` file can also be restored into any engine: it is migrated in a
temporary copy and then copied.

The GUI and `lanova db restore` first write a `pre-restore-*.lanova.jsonl.gz` of
the current data. On SQLite, `lanova db restore x.db` still replaces the file and
keeps the old one.

### Guided data migration

Use `lanova db migrate-to --driver X [--host --port --database --user --password --params | --dsn | --path] [--force]`,
`App.MigrateTo` in Go, or `Bridge.MigrateDatabase` in the GUI. It runs these steps:

1. Validate the target and refuse the database currently in use.
2. Connect, with a 15 s timeout (`db.connect`).
3. Migrate the target schema with goose.
4. Require every Lanova table to be empty (`db.notEmpty`). `--force` empties only the
   Lanova tables. Other tables, and other applications' data, are not touched.
5. Copy all tables in foreign-key order with explicit ids, inside one target transaction.
   On SQL Server this uses `SET IDENTITY_INSERT`.
6. Reset identity sequences. PostgreSQL needs `setval`. MySQL, SQLite and SQL Server
   advance their counters automatically.
7. Verify the row count per table, before and after the commit (`db.verify`).
8. Switch `lanova.json` → `database`, and report per-table counts.

The source database is never written, not even the "moved" activity entry, which
goes into the target. Switching back is either a config change, or `migrate-to`
in the other direction (with `--force` if the old database still has data).

**Concurrency choice.** Migration does not switch live:

- The CLI refuses while another Lanova instance runs.
- The GUI, which is the running instance, stops its web server before copying, leaves it stopped, and returns `restartRequired: true`.
- Lanova then restarts on the new database.

This avoids keeping two databases in sync and leaves no window in which web clients write to the old one.

### Configuration

```json
"database": {
  "driver": "postgres",
  "host": "db.lan", "port": 5432, "database": "lanova",
  "user": "lanova", "password": "…", "params": "sslmode=require",
  "dsn": ""
}
```

- `dsn`, when set, is used as-is.
- `lanova.json` is written owner-only (0600).
- Keys containing `password` or `dsn` are redacted in logs, in activity details and in `lanova config list/get`.
- Error messages and `db status` show a password-free location only.

### Errors (GUI keys under `desktop.errors.`)

| Key | Meaning |
|---|---|
| `db.connect` | The target cannot be reached, or the credentials are wrong. |
| `db.notEmpty` | The target already holds Lanova data. Offer "clear target". |
| `db.versionMismatch` | A schema or backup version is newer than this build, or the versions differ. |
| `db.unsupported` | Unknown driver. |
| `db.badBackup` | The file is not a valid or complete Lanova backup. |
| `db.verify` | The row counts differ after a copy or restore. Nothing was committed. |
| `db.sameDatabase` | The target is the database in use. |

Invalid connection fields come back as `config.invalid` with these problem keys: `dbHostRequired`, `dbNameRequired`, `dbPort`, `dbDriver`.

## How to add another SQL database

1. Write `internal/db/dialect_<id>.go`:
   - implement `Dialect` (start from the closest existing one);
   - `Register` a `Driver` in `init` with its id, name, default port, `database/sql` driver name, goose dialect, migration directory, DSN builder and password-free `Location`.
2. Add `internal/db/migrations/<id>/` with the **same version numbers** as `migrations/sqlite`, creating the tables and columns listed in `internal/db/schema.go`.
3. Add the id to `config.Validate`, `config.ServerDrivers` and the order in `db.Drivers`.
4. Add the expected rewrites to `dialect_test.go`, and an env var to the integration test's `targets()`.
5. Check that the driver is pure Go, so `CGO_ENABLED=0` builds keep working.

From then on, every new migration must be added to **every** set (`TestMigrationSetsAligned` checks that the version numbers match).

## MongoDB evaluation

We checked MongoDB against what Lanova needs:

| Requirement | MongoDB | Verdict |
|---|---|---|
| Relational data and joins: a user's effective permissions join users → user_roles → roles → role_permissions, and sessions join users | Needs embedding (denormalised roles inside users, which must be rewritten on every role edit) or `$lookup` pipelines. That is a second data model, not a dialect. | ✗ |
| Multi-statement transactions (SaveUser, SaveRole, Seed, restore, migration) | Only on replica sets or sharded clusters. A typical single `mongod` on a LAN host has none. Without them, partial writes can leave users without roles. | ✗ (not reliable on the common deployment) |
| Unique, case-insensitive usernames and composite unique keys | Possible with collation indexes. | ✓ |
| goose-style versioned migrations | goose is SQL-only. We would need a separate migration runner and format. | ✗ |
| Future background-task persistence (queue rows, leases, `SELECT … FOR UPDATE`-style claiming) | Possible with `findOneAndUpdate`, but it is a separate implementation from the SQL one. | ~ |
| Portable backup / data migration as a straight copy | Possible in principle, but ids (ObjectId vs integer), types and transactions differ. Verified all-or-nothing restore again needs transactions. | ✗ without replica set |
| Single code path through `database/sql` | Not possible. Every store (auth, activity, trash, stars) would need a second implementation. | ✗ |

**Decision:** MongoDB is not implemented. It cannot meet the transaction and
migration requirements reliably on the deployment people will actually use. It
would also double every data-access path, which conflicts with "one code path".
We would reconsider if Lanova ever introduces a repository interface per store
and makes replica sets a documented requirement.

## Running the integration tests

`internal/db/integration_test.go` always runs on SQLite. It runs against server
databases when these variables hold a DSN:

| Variable | Example |
|---|---|
| `LANOVA_TEST_POSTGRES_DSN` | `postgres://lanova:lanova@localhost:55432/lanova_test?sslmode=disable` |
| `LANOVA_TEST_MYSQL_DSN` | `lanova:lanova@tcp(localhost:53306)/lanova_test` |
| `LANOVA_TEST_MARIADB_DSN` | `lanova:lanova@tcp(localhost:53307)/lanova_test` |
| `LANOVA_TEST_SQLSERVER_DSN` | `sqlserver://sa:Lanova-Test-1@localhost:51433?database=lanova_test` |

**Warning:** the tests drop the Lanova tables in these databases. Use throwaway containers.

Throwaway servers (non-default ports, so local installations are not affected):

```sh
docker run -d --name lanova-pg -e POSTGRES_USER=lanova -e POSTGRES_PASSWORD=lanova -e POSTGRES_DB=lanova_test -p 55432:5432 postgres:17
docker run -d --name lanova-mysql -e MYSQL_ROOT_PASSWORD=root -e MYSQL_USER=lanova -e MYSQL_PASSWORD=lanova -e MYSQL_DATABASE=lanova_test -p 53306:3306 mysql:8.4
docker run -d --name lanova-mariadb -e MARIADB_ROOT_PASSWORD=root -e MARIADB_USER=lanova -e MARIADB_PASSWORD=lanova -e MARIADB_DATABASE=lanova_test -p 53307:3306 mariadb:11
docker run -d --name lanova-mssql -e ACCEPT_EULA=Y -e MSSQL_SA_PASSWORD=Lanova-Test-1 -p 51433:1433 mcr.microsoft.com/mssql/server:2022-latest
# SQL Server has no "create database" variable; once it is up (about 20 s):
docker exec lanova-mssql /opt/mssql-tools18/bin/sqlcmd -C -S localhost -U sa -P Lanova-Test-1 -Q "CREATE DATABASE lanova_test"
```

Run them, from `desktop/`:

```sh
# bash
LANOVA_TEST_POSTGRES_DSN='postgres://lanova:lanova@localhost:55432/lanova_test?sslmode=disable' \
LANOVA_TEST_MYSQL_DSN='lanova:lanova@tcp(localhost:53306)/lanova_test' \
LANOVA_TEST_MARIADB_DSN='lanova:lanova@tcp(localhost:53307)/lanova_test' \
LANOVA_TEST_SQLSERVER_DSN='sqlserver://sa:Lanova-Test-1@localhost:51433?database=lanova_test' \
go test -tags headless -count=1 -v -run 'Integration|Restore' ./internal/db/
```

```powershell
# PowerShell
$env:LANOVA_TEST_POSTGRES_DSN='postgres://lanova:lanova@localhost:55432/lanova_test?sslmode=disable'
$env:LANOVA_TEST_MYSQL_DSN='lanova:lanova@tcp(localhost:53306)/lanova_test'
$env:LANOVA_TEST_MARIADB_DSN='lanova:lanova@tcp(localhost:53307)/lanova_test'
$env:LANOVA_TEST_SQLSERVER_DSN='sqlserver://sa:Lanova-Test-1@localhost:51433?database=lanova_test'
go test -tags headless -count=1 -v -run 'Integration|Restore' ./internal/db/
```

Afterwards: `docker rm -f lanova-pg lanova-mysql lanova-mariadb lanova-mssql`.

The tests cover these, on each engine:

- migrations, run twice;
- meta upsert;
- seed, run twice;
- login, including case-insensitive login;
- session resolve and logout;
- login throttling;
- roles and users, including case-insensitive duplicates;
- insert-ignore on scopes, blocked IPs and stars;
- permission label upsert;
- password change;
- activity, including redaction;
- trash move and restore;
- portable backup, then restore into SQLite and back;
- copying to SQLite and back with `--force` semantics;
- ids continuing after copies;
- restoring a SQLite `.db` backup into every engine.

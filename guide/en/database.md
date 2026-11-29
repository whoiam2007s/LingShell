# Database

Quick access and backups for MySQL / PostgreSQL / SQLite / Redis / MongoDB: connect, query, inspect schema, export and back up without installing a fleet of clients. SQLite takes a local database file — handy for development and desktop apps.

![Database query and result grid](../assets/database.png)

## What you get

- **Connections**: save MySQL / PostgreSQL / SQLite / Redis / MongoDB connections (direct or through an SSH host); passwords live in the secret vault. SQLite only needs a local file path.
- **Query panel**: run SQL, Redis commands or Mongo queries with a syntax-highlighted editor.
- **Result grid**: sortable columns, horizontal scrolling for wide tables, copy cell / row / whole table as CSV, TSV, Markdown or INSERT statements.
- **Read-only protection**: queries run through a read-only path by default (MySQL sets a read-only transaction, PostgreSQL uses a `--csv` read path, SQLite opens with `-readonly`) to avoid accidental writes in production.
- **Schema view**: tables, indexes and constraints; PostgreSQL can reconstruct a `CREATE TABLE` from columns, constraints and indexes; SQLite lists tables and views, column counts, indexes and the original DDL.
- **Ad-hoc queries**: a single read-only statement only; multiple statements are rejected.
- **Switch database / schema** with identifier validation.
- **Redis**: INFO sections, `CLIENT LIST`, `--bigkeys` digest, key browsing (hash / zset pairs, SSCAN paging), client `kill`.
- **Slow logs**: fetch MySQL / PostgreSQL slow logs and digest them (grouping, time distribution).
- **Backups**: MySQL (`mysqldump` + gzip), PostgreSQL (`pg_dump -Fc`), SQLite (whole-file gzip), Mongo (`mongodump`) — run in the background, with size and free-space estimation and a retention policy.
- **Restores**: hit the restore button on a backup row to restore it directly (MySQL / PostgreSQL / SQLite / MongoDB). Restoring is direct by default; tick "back up the current database first" in the dialog if you want a rollback point (the snapshot is named `*-prerestore-*`). When done, the app reports how many objects the target database holds.
- **Exports**: save query results to files.
- **Error translation**: common failures (insufficient privilege, bad credentials, unreachable) get human-readable explanations instead of raw errors.

## How to use it

1. Add a connection: host / port / database / user, store the password in the vault; pick a jump host if needed. For SQLite, choose "SQLite" and point at a local `.db` file.
2. Write the statement in the query panel, check the result grid, then decide whether to export.
3. For backups, pick database and tables, choose a target directory, and let it run in the background.
4. For restores, hit the restore button on a backup row: confirm the overwrite warning, and optionally tick "back up the current database first" to keep a rollback point.
5. For slow queries, pull the slow-log digest and let the AI combine it with execution plans.

## Notes

- Passwords never appear on the command line (env / stdin) and never reach the model context.
- Writes (UPDATE / DELETE / DDL) require approval; validate your conditions with a SELECT in a read-only transaction first.
- Backups land in `~/lingshell-backups/<connection>/` by default; low disk space is reported beforehand.
- **SQLite**: the query panel is read-only — run writes (UPDATE / DELETE / DDL) on the Script tab, and the table / schema / data views refresh after a successful run. Backups are whole-file gzip, not dot-commands. There is no server account: file permissions are yours, so make sure no other program is using the database before deleting or rewriting it.
- A restore overwrites the target database and cannot be undone; a `*-prerestore-*` snapshot only appears if you tick "back up the current database first".
- **Backups and restores work on Windows too** (through the bundled Git Bash) — no need to find a Linux host; if `mysqldump` / `pg_dump` / `mongodump` is missing, the app says "this machine doesn't have xxx".

## Related

- [Ops & troubleshooting](ops.md) · [Hosts & connections](hosts.md) · [AI chat & execution](ai-chat.md)

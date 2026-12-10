/**
 * Runs the Durable Object schema migrations not yet applied, tracked in a `meta` table, inside the
 * caller's transaction. The stored version never goes down: after a rollback to an older release
 * (Worker code rolls back, DO storage does not), the older code runs nothing and leaves the newer
 * version in place, so rolling forward again does not rerun applied migrations. Migrations are
 * additive, so older code keeps working on a newer schema.
 */
export function runMigrations(sql: SqlStorage, migrations: readonly string[]): void {
  sql.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL)");
  const applied =
    sql.exec<{ value: number }>("SELECT value FROM meta WHERE key = 'schema'").toArray()[0]
      ?.value ?? 0;
  if (applied >= migrations.length) return;
  for (const migration of migrations.slice(applied)) sql.exec(migration);
  sql.exec(
    "INSERT INTO meta (key, value) VALUES ('schema', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    migrations.length,
  );
}

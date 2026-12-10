import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { runMigrations } from "../src/durable/migrate.ts";

const schemaOf = (sql: SqlStorage) =>
  sql.exec<{ value: number }>("SELECT value FROM meta WHERE key = 'schema'").one().value;

describe("runMigrations", () => {
  it("applies only new migrations and records the version", async () => {
    const stub = env.THREAD.get(env.THREAD.idFromName("migrate-1@hub.test"));
    await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      const before = schemaOf(sql);
      const extra = "CREATE TABLE probe_a (x INTEGER)";
      runMigrations(sql, [...Array.from({ length: before }, () => "SELECT 1"), extra]);
      expect(schemaOf(sql)).toBe(before + 1);
      // Running again with the same list applies nothing (the CREATE would fail).
      runMigrations(sql, [...Array.from({ length: before }, () => "SELECT 1"), extra]);
      expect(schemaOf(sql)).toBe(before + 1);
    });
  });

  it("never lowers the stored version when older code runs on a newer schema", async () => {
    const stub = env.THREAD.get(env.THREAD.idFromName("migrate-2@hub.test"));
    await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      const newer = schemaOf(sql) + 3;
      sql.exec("UPDATE meta SET value = ? WHERE key = 'schema'", newer);

      runMigrations(sql, ["CREATE TABLE never_runs (x INTEGER)"]);

      expect(schemaOf(sql)).toBe(newer);
      expect(
        sql.exec("SELECT name FROM sqlite_master WHERE name = 'never_runs'").toArray(),
      ).toEqual([]);
    });
  });
});

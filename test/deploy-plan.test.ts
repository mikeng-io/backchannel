import { describe, expect, it } from "vitest";
import {
  claimLink,
  doMigrationsPayload,
  healthShowsVersion,
  migrationQuery,
  parseRelease,
  pendingD1Migrations,
  type Release,
  resourceNames,
  workerMetadata,
  workersDevUrl,
} from "../scripts/deploy-plan.ts";

const release: Release = {
  format: 1,
  version: "0.1.0",
  worker: {
    defaultName: "backchannel",
    mainModule: "index.js",
    compatibilityDate: "2026-12-01",
    compatibilityFlags: ["nodejs_compat"],
    observability: { enabled: true, traces: { enabled: true } },
    durableObjects: [{ binding: "THREAD", className: "Thread" }],
    doMigrations: [
      { tag: "v1", new_sqlite_classes: ["Thread"] },
      { tag: "v2", new_sqlite_classes: ["Other"] },
    ],
  },
  modules: [
    {
      name: "index.js",
      contentType: "application/javascript+module",
      content: "export default {}",
    },
  ],
  d1: {
    binding: "DB",
    migrations: [
      { name: "0001_a.sql", sql: "CREATE TABLE a (x);" },
      { name: "0002_b.sql", sql: "CREATE TABLE b (x)" },
    ],
  },
  kv: [{ binding: "OAUTH_KV", suffix: "oauth" }],
  secrets: ["SETUP_CODE"],
};

describe("deploy plan", () => {
  it("rejects anything that is not a format-1 release", () => {
    expect(() => parseRelease({ format: 2 })).toThrow(/not a Backchannel release/);
    expect(parseRelease(JSON.parse(JSON.stringify(release))).version).toBe("0.1.0");
  });

  it("derives resource names from the Worker name", () => {
    const names = resourceNames("hub-2");
    expect(names.database).toBe("hub-2");
    expect(names.kvTitle("oauth")).toBe("hub-2-oauth");
  });

  it("applies only D1 migrations not yet recorded", () => {
    expect(pendingD1Migrations(release.d1.migrations, ["0001_a.sql"]).map((m) => m.name)).toEqual([
      "0002_b.sql",
    ]);
    expect(pendingD1Migrations(release.d1.migrations, ["0001_a.sql", "0002_b.sql"])).toEqual([]);
  });

  it("records a migration in the same query, with a terminated statement and escaped name", () => {
    expect(migrationQuery({ name: "0002_b.sql", sql: "CREATE TABLE b (x)" })).toBe(
      `CREATE TABLE b (x);\nINSERT INTO "d1_migrations" (name) VALUES ('0002_b.sql');`,
    );
    expect(migrationQuery({ name: "it's.sql", sql: "SELECT 1;" })).toContain("'it''s.sql'");
  });

  it("sends Durable Object migration steps after the deployed tag only", () => {
    const m = release.worker.doMigrations;
    expect(doMigrationsPayload(m, null)).toEqual({
      new_tag: "v2",
      steps: [{ new_sqlite_classes: ["Thread"] }, { new_sqlite_classes: ["Other"] }],
    });
    expect(doMigrationsPayload(m, "v1")).toEqual({
      old_tag: "v1",
      new_tag: "v2",
      steps: [{ new_sqlite_classes: ["Other"] }],
    });
    expect(doMigrationsPayload(m, "v2")).toBeUndefined();
  });

  it("builds first-deploy metadata with bindings, the new secret, and migrations", () => {
    const meta = workerMetadata(
      release,
      { databaseId: "db1", kv: { OAUTH_KV: "kv1" } },
      {
        scriptExists: false,
        newSecrets: { SETUP_CODE: "code" },
        doMigrations: doMigrationsPayload(release.worker.doMigrations, null),
      },
    );

    expect(meta.main_module).toBe("index.js");
    expect(meta.observability).toEqual({ enabled: true, traces: { enabled: true } });
    expect(meta.bindings).toEqual([
      { type: "d1", name: "DB", id: "db1" },
      { type: "kv_namespace", name: "OAUTH_KV", namespace_id: "kv1" },
      { type: "durable_object_namespace", name: "THREAD", class_name: "Thread" },
      { type: "secret_text", name: "SETUP_CODE", text: "code" },
    ]);
    expect(meta).not.toHaveProperty("keep_bindings");
    expect(meta).toHaveProperty("migrations.new_tag", "v2");
  });

  it("keeps existing secrets and omits migrations on an up-to-date redeploy", () => {
    const meta = workerMetadata(
      release,
      { databaseId: "db1", kv: { OAUTH_KV: "kv1" } },
      {
        scriptExists: true,
        newSecrets: {},
        doMigrations: doMigrationsPayload(release.worker.doMigrations, "v2"),
      },
    );

    expect(meta).toHaveProperty("keep_bindings", ["secret_text"]);
    expect(meta).not.toHaveProperty("migrations");
    expect(meta.bindings.some((b) => b.type === "secret_text")).toBe(false);
  });

  it("refuses to build metadata without every KV namespace id", () => {
    expect(() =>
      workerMetadata(
        release,
        { databaseId: "db1", kv: {} },
        { scriptExists: false, newSecrets: {}, doMigrations: undefined },
      ),
    ).toThrow(/OAUTH_KV/);
  });

  it("builds the workers.dev URL and a fragment-only claim link", () => {
    const url = workersDevUrl("backchannel", "alice");
    expect(url).toBe("https://backchannel.alice.workers.dev");
    const link = claimLink(url, "abc_DEF-123");
    expect(link).toBe("https://backchannel.alice.workers.dev/setup#claim=abc_DEF-123");
    expect(new URL(link).search).toBe("");
  });

  it("treats a deploy as live only when /health reports the new version", () => {
    expect(healthShowsVersion({ status: "ok", version: "0.0.2", claimed: true }, "0.0.2")).toBe(
      true,
    );
    expect(healthShowsVersion({ status: "ok", version: "0.0.1" }, "0.0.2")).toBe(false);
    expect(healthShowsVersion(null, "0.0.2")).toBe(false);
  });
});

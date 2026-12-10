import { describe, expect, it } from "vitest";
import {
  claimLink,
  configHasDatabaseId,
  configHasKvId,
  findDatabaseId,
  findKvId,
  hasSecret,
  parseWorkersDevUrl,
  withDatabaseId,
  withKvId,
} from "../scripts/setup-steps.ts";

const config = `{
  "d1_databases": [
    { "binding": "DB", "database_name": "backchannel", "migrations_dir": "migrations" }
  ]
}`;

describe("setup steps", () => {
  it("adds the database id next to the database name and keeps the rest", () => {
    const patched = withDatabaseId(config, "backchannel", "abc-123");

    expect(patched).toContain(`"database_name": "backchannel", "database_id": "abc-123"`);
    expect(patched).toContain(`"migrations_dir": "migrations"`);
    expect(configHasDatabaseId(patched)).toBe(true);
    expect(configHasDatabaseId(config)).toBe(false);
  });

  it("refuses to patch a config without the expected binding", () => {
    expect(() => withDatabaseId("{}", "backchannel", "abc")).toThrow(/no D1 binding/);
  });

  it("finds a database id by exact name", () => {
    const list = JSON.stringify([
      { uuid: "1", name: "backchannel-old" },
      { uuid: "2", name: "backchannel" },
    ]);

    expect(findDatabaseId(list, "backchannel")).toBe("2");
    expect(findDatabaseId("[]", "backchannel")).toBeUndefined();
  });

  it("detects an existing secret by name", () => {
    const list = JSON.stringify([{ name: "SETUP_CODE", type: "secret_text" }]);

    expect(hasSecret(list, "SETUP_CODE")).toBe(true);
    expect(hasSecret("[]", "SETUP_CODE")).toBe(false);
  });

  it("extracts the workers.dev URL from deploy output", () => {
    const out =
      "Uploaded backchannel\nDeployed backchannel triggers\n  https://backchannel.mike.workers.dev\nCurrent Version ID: x";

    expect(parseWorkersDevUrl(out)).toBe("https://backchannel.mike.workers.dev");
    expect(parseWorkersDevUrl("no url here")).toBeUndefined();
  });

  it("adds the KV namespace id to the OAUTH_KV binding once", () => {
    const kvConfig = `{ "kv_namespaces": [{ "binding": "OAUTH_KV" }] }`;
    const patched = withKvId(kvConfig, "kv-1");

    expect(configHasKvId(kvConfig)).toBe(false);
    expect(patched).toContain(`{ "binding": "OAUTH_KV", "id": "kv-1" }`);
    expect(configHasKvId(patched)).toBe(true);
    expect(() => withKvId("{}", "kv-1")).toThrow(/no/);
  });

  it("finds a KV namespace id by exact title", () => {
    const list = JSON.stringify([
      { id: "a", title: "backchannel-oauth-old" },
      { id: "b", title: "backchannel-oauth" },
    ]);

    expect(findKvId(list, "backchannel-oauth")).toBe("b");
  });

  it("builds a claim link that carries the code only in the fragment", () => {
    const link = claimLink("https://hub.example.workers.dev", "abc_DEF-123");

    expect(link).toBe("https://hub.example.workers.dev/setup#claim=abc_DEF-123");
    expect(new URL(link).pathname).toBe("/setup");
    expect(new URL(link).search).toBe("");
  });
});

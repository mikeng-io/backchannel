import { env } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import pkg from "../package.json" with { type: "json" };

const health = () => exports.default.fetch("https://hub.test/health");

describe("GET /health", () => {
  it("reports an unclaimed instance before an owner exists", async () => {
    const res = await health();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", version: pkg.version, claimed: false });
  });

  it("reports a claimed instance once an owner exists", async () => {
    await env.DB.prepare("INSERT INTO owner (id, created_at) VALUES (1, ?)").bind(Date.now()).run();

    expect(await (await health()).json()).toMatchObject({ claimed: true });
  });

  it("returns 404 for unknown routes", async () => {
    const res = await exports.default.fetch("https://hub.test/nope");

    expect(res.status).toBe(404);
  });
});

describe("owner table", () => {
  it("rejects a second owner", async () => {
    const insert = (id: number) =>
      env.DB.prepare("INSERT INTO owner (id, created_at) VALUES (?, ?)").bind(id, Date.now()).run();

    await insert(1);
    await expect(insert(2)).rejects.toThrow(/CHECK constraint failed/);
  });
});

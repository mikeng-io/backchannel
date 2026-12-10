import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

describe("GET /health", () => {
  it("reports status and version", async () => {
    const res = await exports.default.fetch("https://hub.test/health");

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", version: "0.0.0" });
  });

  it("returns 404 for unknown routes", async () => {
    const res = await exports.default.fetch("https://hub.test/nope");

    expect(res.status).toBe(404);
  });
});

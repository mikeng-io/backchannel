import { env } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { completeClaim, issueRegistrationOptions, setupGate } from "../src/owner/claim.ts";
import { createRegistration } from "./support/soft-authenticator.ts";

const ORIGIN = "https://hub.test";
const RP = { id: "hub.test", origin: ORIGIN };
const SETUP_CODE = "test-setup-code-0123456789";

const post = (path: string, body: unknown) =>
  exports.default.fetch(`${ORIGIN}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

async function requestChallenge(setupCode = SETUP_CODE): Promise<string> {
  const res = await post("/setup/options", { setupCode });
  expect(res.status).toBe(200);
  const options = (await res.json()) as { challenge: string };
  return options.challenge;
}

async function claimViaHttp(origin = ORIGIN) {
  const challenge = await requestChallenge();
  const response = await createRegistration({ challenge, rpId: "hub.test", origin });
  return post("/setup/verify", { setupCode: SETUP_CODE, response });
}

const count = async (table: "owner" | "passkeys" | "webauthn_challenges") =>
  (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())?.n;

describe("GET /setup", () => {
  it("serves the claim page with a nonce-based CSP while unclaimed", async () => {
    const res = await exports.default.fetch(`${ORIGIN}/setup`);

    expect(res.status).toBe(200);
    const csp = res.headers.get("content-security-policy") ?? "";
    const nonce = /script-src 'nonce-([^']+)'/.exec(csp)?.[1];
    expect(nonce).toBeDefined();
    const html = await res.text();
    expect(html).toContain(`<script nonce="${nonce}">`);
    // Claim links put the code in the fragment; the page reads it client-side.
    expect(html).toContain('get("claim")');
  });

  it("returns 410 once claimed", async () => {
    expect((await claimViaHttp()).status).toBe(201);

    expect((await exports.default.fetch(`${ORIGIN}/setup`)).status).toBe(410);
  });
});

describe("POST /setup/options", () => {
  it("rejects a wrong setup code without issuing a challenge", async () => {
    const res = await post("/setup/options", { setupCode: "wrong-code" });

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "invalid_setup_code" });
    expect(await count("webauthn_challenges")).toBe(0);
  });

  it("rejects a malformed body", async () => {
    const res = await post("/setup/options", { code: SETUP_CODE });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_request" });
  });
});

describe("POST /setup/verify", () => {
  it("claims the instance with a valid passkey registration", async () => {
    const res = await claimViaHttp();

    expect(res.status).toBe(201);
    expect(await count("owner")).toBe(1);
    expect(await count("passkeys")).toBe(1);
    const health = await (await exports.default.fetch(`${ORIGIN}/health`)).json();
    expect(health).toMatchObject({ claimed: true });
  });

  it("refuses a second claim", async () => {
    await claimViaHttp();

    const res = await post("/setup/options", { setupCode: SETUP_CODE });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "already_claimed" });
  });

  it("rejects a registration made for another origin", async () => {
    const res = await claimViaHttp("https://evil.test");

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_registration" });
    expect(await count("owner")).toBe(0);
  });

  it("rejects a challenge that was never issued", async () => {
    const response = await createRegistration({
      challenge: "bm90LWlzc3VlZA",
      rpId: "hub.test",
      origin: ORIGIN,
    });

    const res = await post("/setup/verify", { setupCode: SETUP_CODE, response });
    expect(res.status).toBe(400);
    expect(await count("owner")).toBe(0);
  });

  it("requires the setup code again at verification", async () => {
    const challenge = await requestChallenge();
    const response = await createRegistration({ challenge, rpId: "hub.test", origin: ORIGIN });

    const res = await post("/setup/verify", { setupCode: "wrong-code", response });
    expect(res.status).toBe(401);
    expect(await count("owner")).toBe(0);
  });
});

describe("completeClaim", () => {
  it("consumes the challenge, so a replayed registration is rejected", async () => {
    const { challenge } = await issueRegistrationOptions(env.DB, RP, Date.now());
    const response = await createRegistration({ challenge, rpId: RP.id, origin: ORIGIN });

    expect(await completeClaim(env.DB, RP, response, false, Date.now())).toEqual({ ok: true });
    expect(await completeClaim(env.DB, RP, response, true, Date.now())).toEqual({
      ok: false,
      code: "invalid_registration",
    });
  });

  it("rejects an expired challenge", async () => {
    const issuedAt = Date.now();
    const { challenge } = await issueRegistrationOptions(env.DB, RP, issuedAt);
    const response = await createRegistration({ challenge, rpId: RP.id, origin: ORIGIN });

    const result = await completeClaim(env.DB, RP, response, false, issuedAt + 5 * 60_000);
    expect(result).toEqual({ ok: false, code: "invalid_registration" });
  });

  it("in reset mode replaces the owner and removes the old passkeys", async () => {
    const first = await issueRegistrationOptions(env.DB, RP, Date.now());
    await completeClaim(
      env.DB,
      RP,
      await createRegistration({ challenge: first.challenge, rpId: RP.id, origin: ORIGIN }),
      false,
      Date.now(),
    );
    const oldKey = await env.DB.prepare("SELECT id FROM passkeys").first<{ id: string }>();

    const second = await issueRegistrationOptions(env.DB, RP, Date.now());
    const result = await completeClaim(
      env.DB,
      RP,
      await createRegistration({ challenge: second.challenge, rpId: RP.id, origin: ORIGIN }),
      true,
      Date.now(),
    );

    expect(result).toEqual({ ok: true });
    expect(await count("owner")).toBe(1);
    const keys = await env.DB.prepare("SELECT id FROM passkeys").all<{ id: string }>();
    expect(keys.results).toHaveLength(1);
    expect(keys.results[0]?.id).not.toBe(oldKey?.id);
  });
});

describe("setupGate", () => {
  it("is open before a claim, closed after, and open in reset mode only with RESET_OWNER=1", async () => {
    expect(await setupGate(env.DB, undefined)).toEqual({ open: true, reset: false });

    await env.DB.prepare("INSERT INTO owner (id, created_at) VALUES (1, 0)").run();

    expect(await setupGate(env.DB, undefined)).toEqual({ open: false });
    expect(await setupGate(env.DB, "true")).toEqual({ open: false });
    expect(await setupGate(env.DB, "1")).toEqual({ open: true, reset: true });
  });
});

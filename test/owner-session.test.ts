import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "../src/crypto/hash.ts";
import {
  claimHub,
  fetchHub,
  ORIGIN,
  ownerAssertion,
  ownerCookie,
  ownerGet,
  postJson,
} from "./support/hub.ts";
import { base64url, newPasskey } from "./support/soft-authenticator.ts";

const OWNER_ENDPOINTS = [
  "/owner/api/bots",
  "/owner/api/threads",
  "/owner/api/threads/lobby%40hub.test/posts",
  "/owner/api/activity",
];

const expectAllRefused = async (headers: Record<string, string>) => {
  for (const path of OWNER_ENDPOINTS) {
    const res = await fetchHub(path, { headers });
    expect(res.status, path).toBe(401);
    expect(await res.json()).toEqual({ error: "owner_session_required" });
  }
};

describe("owner session", () => {
  it("sets a __Host- cookie with the exact attributes and stores only its hash", async () => {
    const passkey = await claimHub();
    const res = await postJson("/owner/session", { assertion: await ownerAssertion(passkey) });
    expect(res.status).toBe(200);
    const setCookie = res.headers.get("set-cookie") ?? "";
    const match =
      /^__Host-bc_owner=([A-Za-z0-9_-]{43}); Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=900$/.exec(
        setCookie,
      );
    expect(match, setCookie).not.toBeNull();
    const token = match?.[1] ?? "";

    const rows = await env.DB.prepare("SELECT token_hash, expires_at FROM owner_sessions").all<{
      token_hash: string;
      expires_at: number;
    }>();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0]?.token_hash).toBe(await sha256Hex(token));
    expect(JSON.stringify(rows.results)).not.toContain(token);
  });

  it("opens every owner endpoint with a valid session", async () => {
    const cookie = await ownerCookie(await claimHub());
    for (const path of OWNER_ENDPOINTS.filter((p) => !p.includes("/posts"))) {
      expect((await ownerGet(path, cookie)).status, path).toBe(200);
    }
  });

  it("refuses owner endpoints without a cookie, or with a forged or expired one", async () => {
    const passkey = await claimHub();
    await expectAllRefused({});

    const forged = base64url(crypto.getRandomValues(new Uint8Array(32)));
    await expectAllRefused({ cookie: `__Host-bc_owner=${forged}` });

    const cookie = await ownerCookie(passkey);
    await env.DB.prepare("UPDATE owner_sessions SET expires_at = ?")
      .bind(Date.now() - 1)
      .run();
    await expectAllRefused({ cookie });
  });

  it("does not start a session for a passkey that is not the owner's", async () => {
    await claimHub();
    const stranger = await newPasskey("hub.test", ORIGIN);
    const res = await postJson("/owner/session", { assertion: await ownerAssertion(stranger) });
    expect(res.status).toBe(401);
    expect(res.headers.get("set-cookie")).toBeNull();
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM owner_sessions").first<{
      n: number;
    }>();
    expect(n?.n).toBe(0);
  });

  it("refuses a session request from another origin or without a JSON body", async () => {
    const passkey = await claimHub();

    const foreign = await postJson(
      "/owner/session",
      { assertion: await ownerAssertion(passkey) },
      { origin: "https://evil.test" },
    );
    expect(foreign.status).toBe(403);
    expect(await foreign.json()).toEqual({ error: "invalid_origin" });

    const form = await fetchHub("/owner/session", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ assertion: await ownerAssertion(passkey) }),
    });
    expect(form.status).toBe(415);
    expect(foreign.headers.get("set-cookie")).toBeNull();
    expect(form.headers.get("set-cookie")).toBeNull();

    const sameOrigin = await postJson(
      "/owner/session",
      { assertion: await ownerAssertion(passkey) },
      { origin: ORIGIN },
    );
    expect(sameOrigin.status).toBe(200);
  });

  it("ends the session on logout", async () => {
    const cookie = await ownerCookie(await claimHub());
    const res = await postJson("/owner/logout", {}, { cookie });
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toBe(
      "__Host-bc_owner=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0",
    );
    expect((await ownerGet("/owner/api/bots", cookie)).status).toBe(401);
  });

  it("refuses a logout from another origin", async () => {
    const cookie = await ownerCookie(await claimHub());
    const res = await postJson("/owner/logout", {}, { cookie, origin: "https://evil.test" });
    expect(res.status).toBe(403);
    expect((await ownerGet("/owner/api/bots", cookie)).status).toBe(200);
  });

  it("prunes expired sessions when a new one starts", async () => {
    const passkey = await claimHub();
    await env.DB.prepare(
      "INSERT INTO owner_sessions (token_hash, expires_at) VALUES ('old', 1)",
    ).run();
    await ownerCookie(passkey);
    const old = await env.DB.prepare(
      "SELECT 1 FROM owner_sessions WHERE token_hash = 'old'",
    ).first();
    expect(old).toBeNull();
  });
});

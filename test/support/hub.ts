// Drives the hub over HTTP the way a browser and an MCP client would.
import { exports } from "cloudflare:workers";
import { expect } from "vitest";
import { base64url, newPasskey } from "./soft-authenticator.ts";

export const ORIGIN = "https://hub.test";
export const SETUP_CODE = "test-setup-code-0123456789";
export const REDIRECT_URI = "http://127.0.0.1:33418/callback";

export const fetchHub = (path: string, init?: RequestInit) =>
  exports.default.fetch(`${ORIGIN}${path}`, init);

export const postJson = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetchHub(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

/** Claims the hub and returns the owner's passkey. */
export async function claimHub() {
  const passkey = await newPasskey("hub.test", ORIGIN);
  const options = (await (await postJson("/setup/options", { setupCode: SETUP_CODE })).json()) as {
    challenge: string;
  };
  const res = await postJson("/setup/verify", {
    setupCode: SETUP_CODE,
    response: passkey.register(options.challenge),
  });
  expect(res.status).toBe(201);
  return passkey;
}

export async function registerClient(clientName: string): Promise<string> {
  const res = await postJson("/oauth/register", {
    client_name: clientName,
    redirect_uris: [REDIRECT_URI],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { client_id: string }).client_id;
}

/** Starts an authorization: returns the consent handle and the browser-binding cookie. */
export async function openConsent(clientId: string) {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
  );
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "state-1",
    scope: "read",
    resource: `${ORIGIN}/mcp`,
  });
  const res = await fetchHub(`/authorize?${query}`);
  const html = await res.text();
  expect(res.status, html).toBe(200);
  const handle = /name="handle" value="([^"]+)"/.exec(html)?.[1];
  expect(handle).toBeDefined();
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  return { handle: handle as string, cookie, verifier, html, headers: res.headers };
}

export async function approvalAssertion(passkey: Awaited<ReturnType<typeof newPasskey>>) {
  const options = (await (await postJson("/authorize/passkey-options", {})).json()) as {
    challenge: string;
  };
  return passkey.assert(options.challenge);
}

export async function exchangeCode(clientId: string, redirectTo: string, verifier: string) {
  const code = new URL(redirectTo).searchParams.get("code");
  expect(code).toBeTruthy();
  const res = await fetchHub("/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: code as string,
      redirect_uri: REDIRECT_URI,
      client_id: clientId,
      code_verifier: verifier,
      resource: `${ORIGIN}/mcp`,
    }),
  });
  const body = (await res.json()) as { access_token: string; scope: string };
  expect(res.status, JSON.stringify(body)).toBe(200);
  return body;
}

let rpcId = 0;
export async function mcpCall(token: string, method: string, params: unknown = {}) {
  const res = await fetchHub("/mcp", {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
  });
  return res;
}

/** Full pairing: claim (if passkey not given), register, consent, approve, token. */
export async function pairBot(opts: {
  passkey: Awaited<ReturnType<typeof newPasskey>>;
  clientName: string;
  botHandle: string;
  kind: "self" | "vendor" | "client";
  scopes: string[];
}) {
  const clientId = await registerClient(opts.clientName);
  const consent = await openConsent(clientId);
  const res = await postJson(
    "/authorize",
    {
      decision: "approve",
      handle: consent.handle,
      botHandle: opts.botHandle,
      kind: opts.kind,
      scopes: opts.scopes,
      assertion: await approvalAssertion(opts.passkey),
    },
    { cookie: consent.cookie },
  );
  const body = (await res.json()) as { redirectTo: string };
  expect(res.status, JSON.stringify(body)).toBe(200);
  return exchangeCode(clientId, body.redirectTo, consent.verifier);
}

/** A fresh owner passkey assertion for the owner pages (/bots, /owner/session). */
export async function ownerAssertion(passkey: Awaited<ReturnType<typeof newPasskey>>) {
  const options = (await (await postJson("/bots/passkey-options", {})).json()) as {
    challenge: string;
  };
  return passkey.assert(options.challenge);
}

/** Starts an owner session and returns the `Cookie` header value that carries it. */
export async function ownerCookie(passkey: Awaited<ReturnType<typeof newPasskey>>) {
  const res = await postJson("/owner/session", { assertion: await ownerAssertion(passkey) });
  expect(res.status).toBe(200);
  const cookie = res.headers.get("set-cookie")?.split(";")[0];
  expect(cookie).toMatch(/^__Host-bc_owner=/);
  return cookie as string;
}

export const ownerGet = (path: string, cookie: string) => fetchHub(path, { headers: { cookie } });

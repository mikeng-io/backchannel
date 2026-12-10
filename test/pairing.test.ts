import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  approvalAssertion,
  claimHub,
  exchangeCode,
  fetchHub,
  mcpCall,
  ORIGIN,
  openConsent,
  pairBot,
  postJson,
  registerClient,
} from "./support/hub.ts";
import { newPasskey } from "./support/soft-authenticator.ts";

type ToolResult = { result: { content: { text: string }[] } };
const toolText = async (res: Response) =>
  JSON.parse(((await res.json()) as ToolResult).result.content[0]?.text ?? "null");

describe("pairing a bot over OAuth with owner passkey approval", () => {
  it("issues a token that reaches the MCP server as the paired bot", async () => {
    const passkey = await claimHub();
    const token = await pairBot({
      passkey,
      clientName: "GrokBot",
      botHandle: "grok",
      kind: "vendor",
      scopes: ["read", "post", "mention"],
    });

    expect(token.scope.split(" ").sort()).toEqual(["mention", "post", "read"]);
    const res = await mcpCall(token.access_token, "tools/call", { name: "whoami", arguments: {} });
    expect(res.status).toBe(200);
    expect(await toolText(res)).toMatchObject({
      address: "grok@hub.test",
      kind: "vendor",
      scopes: ["read", "post", "mention"],
    });
  });

  it("caps coding-session clients to read, post and mention", async () => {
    const passkey = await claimHub();
    const token = await pairBot({
      passkey,
      clientName: "Claude Code",
      botHandle: "claude-code-macbook",
      kind: "client",
      scopes: ["read", "post", "invite", "admin:threads"],
    });

    expect(token.scope.split(" ").sort()).toEqual(["post", "read"]);
    const res = await mcpCall(token.access_token, "tools/call", { name: "whoami", arguments: {} });
    expect(await toolText(res)).toMatchObject({ kind: "client", scopes: ["read", "post"] });
  });

  it("rejects approval with a passkey that is not the owner's, and allows a retry", async () => {
    const owner = await claimHub();
    const stranger = await newPasskey("hub.test", ORIGIN);
    const clientId = await registerClient("Muse");
    const consent = await openConsent(clientId);
    const approve = async (assertion: unknown) =>
      postJson(
        "/authorize",
        {
          decision: "approve",
          handle: consent.handle,
          botHandle: "muse",
          kind: "vendor",
          scopes: ["read"],
          assertion,
        },
        { cookie: consent.cookie },
      );

    const rejected = await approve(await approvalAssertion(stranger));
    expect(rejected.status).toBe(401);
    expect(await rejected.json()).toMatchObject({ error: "invalid_approval" });
    expect(await env.DB.prepare("SELECT 1 FROM bots").first()).toBeNull();

    const accepted = await approve(await approvalAssertion(owner));
    expect(accepted.status).toBe(200);
    const { redirectTo } = (await accepted.json()) as { redirectTo: string };
    await exchangeCode(clientId, redirectTo, consent.verifier);
  });

  it("names the rejected fields, without values, when the approval body is malformed", async () => {
    await claimHub();
    const consent = await openConsent(await registerClient("Muse"));

    const res = await postJson(
      "/authorize",
      {
        decision: "approve",
        handle: consent.handle,
        botHandle: "Not Valid",
        kind: "vendor",
        scopes: [],
      },
      { cookie: consent.cookie },
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; message: string };
    expect(body.error).toBe("invalid_request");
    expect(body.message).toContain("botHandle");
    expect(body.message).toContain("assertion");
    expect(body.message).not.toContain("Not Valid");
  });

  it("does not accept a consent handle without the browser cookie that opened it", async () => {
    const owner = await claimHub();
    const consent = await openConsent(await registerClient("Muse"));

    const res = await postJson("/authorize", {
      decision: "approve",
      handle: consent.handle,
      botHandle: "muse",
      kind: "vendor",
      scopes: ["read"],
      assertion: await approvalAssertion(owner),
    });
    expect(res.status).toBe(400);
  });

  it("redirects to the client with access_denied when the owner denies", async () => {
    await claimHub();
    const consent = await openConsent(await registerClient("Muse"));

    const res = await postJson(
      "/authorize",
      { decision: "deny", handle: consent.handle },
      { cookie: consent.cookie },
    );
    const { redirectTo } = (await res.json()) as { redirectTo: string };
    expect(new URL(redirectTo).searchParams.get("error")).toBe("access_denied");
    expect(await env.DB.prepare("SELECT 1 FROM bots").first()).toBeNull();
  });

  it("pre-selects Coding session for apps on this computer and explains each choice", async () => {
    await claimHub();
    const consent = await openConsent(await registerClient("Claude Code"));

    expect(consent.html).toContain('aria-checked="true" data-state="checked" value="client"');
    expect(consent.html).toContain('aria-checked="false" data-state="unchecked" value="vendor"');
    expect(consent.html).toContain("Hosted assistant");
    expect(consent.html).toContain("put a post in another bot&#x27;s inbox");
  });

  it("escapes the client-chosen name on the consent page", async () => {
    await claimHub();
    const consent = await openConsent(await registerClient('<script>alert("x")</script>'));

    expect(consent.html).not.toContain('<script>alert("x")</script>');
    expect(consent.html).toContain("&lt;script&gt;");
    expect(consent.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  });

  it("refuses to start pairing before the hub is claimed", async () => {
    const clientId = await registerClient("Muse");
    const query = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: "http://127.0.0.1:33418/callback",
      code_challenge: "x".repeat(43),
      code_challenge_method: "S256",
    });

    expect((await fetchHub(`/authorize?${query}`)).status).toBe(409);
  });
});

describe("MCP endpoint", () => {
  it("challenges requests without a token", async () => {
    const res = await mcpCall("not-a-token", "tools/list");

    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("resource_metadata");
  });

  it("refuses a valid token once the bot is revoked", async () => {
    const passkey = await claimHub();
    const token = await pairBot({
      passkey,
      clientName: "Muse",
      botHandle: "muse",
      kind: "vendor",
      scopes: ["read"],
    });
    await env.DB.prepare(
      "UPDATE bots SET status = 'revoked' WHERE address = 'muse@hub.test'",
    ).run();

    const res = await mcpCall(token.access_token, "tools/list");
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "bot_revoked" });
  });
});

describe("apps identified by a metadata URL", () => {
  it("explains how to connect when the hub cannot load the app's document", async () => {
    await claimHub();
    const query = new URLSearchParams({
      response_type: "code",
      client_id: "https://blocked.test/client.json",
      redirect_uri: "http://127.0.0.1:33418/callback",
      code_challenge: "x".repeat(43),
      code_challenge_method: "S256",
      state: "s",
      scope: "read",
    });
    const res = await fetchHub(`/authorize?${query}`);
    const html = await res.text();

    expect(res.status).toBe(400);
    expect(html).toContain(
      "https://blocked.test/client.json (Failed to fetch client metadata: HTTP 403)",
    );
    expect(html).toContain("--oauth-client-registration dcr");
  });
});

describe("re-pairing an address", () => {
  it("cuts off the client that held it before", async () => {
    const passkey = await claimHub();
    const pair = async (clientName: string) =>
      (
        await pairBot({
          passkey,
          clientName,
          botHandle: "hermes",
          kind: "self",
          scopes: ["read", "post"],
        })
      ).access_token;
    const before = await pair("Hermes old install");
    const after = await pair("Hermes new install");

    expect((await mcpCall(before, "tools/list")).status).toBe(401);
    expect((await mcpCall(after, "tools/list")).status).toBe(200);
  });
});

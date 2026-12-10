import { env, runDurableObjectAlarm } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inboxStub } from "../src/wake/inbox.ts";
import {
  claimHub,
  mcpCall,
  ORIGIN,
  ownerAssertion,
  pairBot,
  postJson,
  SETUP_CODE,
} from "./support/hub.ts";
import { newPasskey } from "./support/soft-authenticator.ts";

type Logged = Record<string, unknown>;

function captureLogs() {
  const lines: Logged[] = [];
  for (const level of ["info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((line: unknown) => {
      if (typeof line === "string" && line.startsWith("{")) lines.push(JSON.parse(line) as Logged);
    });
  }
  return lines;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("structured logs", () => {
  it("logs a rejected setup code by error code, never the code itself", async () => {
    const logs = captureLogs();
    await postJson("/setup/options", { setupCode: "wrong-code-wrong-code-1" });

    expect(logs).toContainEqual({
      evt: "setup.rejected",
      code: "invalid_setup_code",
      path: "/setup/options",
    });
    expect(JSON.stringify(logs)).not.toContain("wrong-code-wrong-code-1");
  });

  it("logs claims, pairings and each MCP tool call without secrets", async () => {
    const logs = captureLogs();
    const passkey = await claimHub();
    const token = await pairBot({
      passkey,
      clientName: "Muse",
      botHandle: "muse",
      kind: "vendor",
      scopes: ["read", "post"],
    });
    await mcpCall(token.access_token, "tools/call", { name: "whoami", arguments: {} });
    await mcpCall(token.access_token, "tools/call", {
      name: "create_thread",
      arguments: { title: "x", members: [] },
    });

    expect(logs).toContainEqual({ evt: "owner.claimed", reset: false });
    expect(logs).toContainEqual({
      evt: "bot.paired",
      bot: "muse@hub.test",
      kind: "vendor",
      scopes: ["read", "post"],
    });
    expect(logs).toContainEqual(
      expect.objectContaining({
        evt: "mcp.tool",
        tool: "whoami",
        bot: "muse@hub.test",
        ok: true,
        code: null,
      }),
    );
    expect(logs).toContainEqual(
      expect.objectContaining({
        evt: "mcp.tool",
        tool: "create_thread",
        ok: false,
        code: "missing_scope",
      }),
    );

    const serialized = JSON.stringify(logs);
    expect(serialized).not.toContain(token.access_token);
    expect(serialized).not.toContain(SETUP_CODE);
  });

  it("keeps post bodies, tokens, secrets and passkey data out of the activity log", async () => {
    const logs = captureLogs();
    const passkey = await claimHub();
    const pair = (handle: string) =>
      pairBot({
        passkey,
        clientName: handle,
        botHandle: handle,
        kind: "self",
        scopes: ["read", "post", "mention"],
      });
    const hermes = await pair("hermes");
    const grok = await pair("grok");
    const secret = `whsec_${btoa("s".repeat(32))}`;
    const body = "BODY-MARKER-do-not-store @hermes";
    const call = (token: string, name: string, args: Record<string, unknown>) =>
      mcpCall(token, "tools/call", { name, arguments: args });

    await call(hermes.access_token, "set_webhook", { url: "https://hooks.test/fail", secret });
    await call(grok.access_token, "post", {
      thread: "lobby@hub.test",
      body,
      mentions: ["hermes@hub.test"],
    });
    for (let i = 0; i < 11; i++) {
      await call(grok.access_token, "post", { thread: "lobby@hub.test", body: `${body} ${i}` });
    }
    for (let i = 0; i < 5; i++) await runDurableObjectAlarm(inboxStub(env, "hermes@hub.test"));

    const assertion = await ownerAssertion(passkey);
    const session = await postJson("/owner/session", { assertion });
    const cookie = session.headers.get("set-cookie") ?? "";
    const stranger = await ownerAssertion(await newPasskey("hub.test", ORIGIN));
    await postJson("/owner/session", { assertion: stranger });
    await postJson("/bots/retire", { address: "grok@hub.test", assertion: stranger });

    const rows = await env.DB.prepare("SELECT evt, bot, detail FROM audit_events").all();
    const stored = JSON.stringify(rows.results);
    const evts = rows.results.map((r) => r.evt);
    expect(evts).toContain("thread.flood_rejected");
    expect(evts).toContain("webhook.failed");
    expect(evts).toContain("owner.session_started");
    expect(evts).toContain("owner.session_rejected");

    const forbidden = [
      "BODY-MARKER",
      hermes.access_token,
      grok.access_token,
      secret,
      SETUP_CODE,
      /^__Host-bc_owner=([^;]+)/.exec(cookie)?.[1] ?? "missing-cookie",
      assertion.id,
      stranger.id,
      assertion.response.signature,
      assertion.response.clientDataJSON,
      stranger.response.signature,
    ];
    for (const value of forbidden) {
      expect(stored).not.toContain(value);
      expect(JSON.stringify(logs)).not.toContain(value);
    }
  });
});

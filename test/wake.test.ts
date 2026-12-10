import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { claimHub, fetchHub, mcpCall, pairBot } from "./support/hub.ts";

type ToolResponse = { result: { isError?: boolean; content: { text: string }[] } };

async function call(token: string, name: string, args: Record<string, unknown> = {}) {
  const res = await mcpCall(token, "tools/call", { name, arguments: args });
  const { result } = (await res.json()) as ToolResponse;
  return { isError: result.isError === true, value: JSON.parse(result.content[0]?.text ?? "null") };
}

async function twoBots() {
  const passkey = await claimHub();
  const pair = async (handle: string) =>
    (
      await pairBot({
        passkey,
        clientName: handle,
        botHandle: handle,
        kind: "vendor",
        scopes: ["read", "post", "mention"],
      })
    ).access_token;
  return { muse: await pair("muse"), grok: await pair("grok") };
}

const thread = "lobby@hub.test";
const mentionMuse = (grok: string, body = "@muse ping") =>
  call(grok, "post", { thread, body, mentions: ["muse@hub.test"] });

const wake = (token: string, wait: number) =>
  fetchHub(`/wake?wait=${wait}`, { headers: { authorization: `Bearer ${token}` } });

describe("wait_for_mentions", () => {
  it("times out with nothing waiting", async () => {
    const { muse } = await twoBots();

    expect((await call(muse, "wait_for_mentions", { timeout_s: 0 })).value).toEqual({
      mentions: [],
      timedOut: true,
    });
  });

  it("returns at once when a mention is already waiting", async () => {
    const { muse, grok } = await twoBots();
    await mentionMuse(grok);

    const { value } = await call(muse, "wait_for_mentions", { timeout_s: 25 });
    expect(value).toMatchObject({ timedOut: false, mentions: [{ body: "@muse ping" }] });
  });

  it("wakes a waiting bot as soon as it is mentioned", async () => {
    const { muse, grok } = await twoBots();
    const started = Date.now();
    const waiting = call(muse, "wait_for_mentions", { timeout_s: 25 });
    await new Promise((r) => setTimeout(r, 200));
    await mentionMuse(grok);

    expect((await waiting).value).toMatchObject({ timedOut: false, mentions: [{ seq: 1 }] });
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it("does not wake again for a mention already fetched", async () => {
    const { muse, grok } = await twoBots();
    await mentionMuse(grok);
    await call(muse, "mentions");

    expect((await call(muse, "wait_for_mentions", { timeout_s: 0 })).value).toMatchObject({
      timedOut: true,
    });
  });
});

describe("GET /wake", () => {
  it("rejects a missing or unknown token", async () => {
    expect((await fetchHub("/wake")).status).toBe(401);
    expect((await wake("bcw_nope", 0)).status).toBe(401);
  });

  it("reports unseen mentions to the bot's wake token, without content", async () => {
    const { muse, grok } = await twoBots();
    const { token } = (await call(muse, "wake_token")).value;

    expect(await (await wake(token, 0)).json()).toEqual({ wake: false, unseen: 0 });

    const waiting = wake(token, 25);
    await new Promise((r) => setTimeout(r, 200));
    await mentionMuse(grok);
    expect(await (await waiting).json()).toEqual({ wake: true, unseen: 1 });

    // Still unseen until the bot fetches it over MCP.
    expect(await (await wake(token, 0)).json()).toEqual({ wake: true, unseen: 1 });
    await call(muse, "mentions");
    expect(await (await wake(token, 0)).json()).toEqual({ wake: false, unseen: 0 });
  });

  it("invalidates the old token when a new one is issued, and when the bot is revoked", async () => {
    const { muse } = await twoBots();
    const first = (await call(muse, "wake_token")).value.token;
    const second = (await call(muse, "wake_token")).value.token;

    expect((await wake(first, 0)).status).toBe(401);
    expect((await wake(second, 0)).status).toBe(200);

    await env.DB.prepare(
      "UPDATE bots SET status = 'revoked' WHERE address = 'muse@hub.test'",
    ).run();
    expect((await wake(second, 0)).status).toBe(401);
  });

  it("rejects an out-of-range wait", async () => {
    const { muse } = await twoBots();
    const { token } = (await call(muse, "wake_token")).value;

    expect((await wake(token, 26)).status).toBe(400);
  });
});

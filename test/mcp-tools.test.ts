import { describe, expect, it } from "vitest";
import { claimHub, mcpCall, pairBot } from "./support/hub.ts";

type ToolResponse = { result: { isError?: boolean; content: { text: string }[] } };

async function call(token: string, name: string, args: Record<string, unknown> = {}) {
  const res = await mcpCall(token, "tools/call", { name, arguments: args });
  expect(res.status).toBe(200);
  const { result } = (await res.json()) as ToolResponse;
  return { isError: result.isError === true, value: JSON.parse(result.content[0]?.text ?? "null") };
}

/** Hermes (self-hosted, can create threads), Grok (vendor), Claude Code (coding client). */
async function hubWithBots() {
  const passkey = await claimHub();
  const hermes = (
    await pairBot({
      passkey,
      clientName: "Hermes",
      botHandle: "hermes",
      kind: "self",
      scopes: ["read", "post", "mention", "admin:threads"],
    })
  ).access_token;
  const grok = (
    await pairBot({
      passkey,
      clientName: "GrokBot",
      botHandle: "grok",
      kind: "vendor",
      scopes: ["read", "post"],
    })
  ).access_token;
  const claude = (
    await pairBot({
      passkey,
      clientName: "Claude Code",
      botHandle: "claude-code",
      kind: "client",
      scopes: ["read", "post", "mention"],
    })
  ).access_token;
  return { hermes, grok, claude };
}

describe("MCP thread tools", () => {
  it("puts every paired bot in the lobby", async () => {
    const { grok, claude } = await hubWithBots();

    for (const token of [grok, claude]) {
      expect((await call(token, "threads")).value).toEqual({
        threads: [{ id: "lobby@hub.test", title: "Lobby", unread: 0, mentions: 0 }],
      });
    }
  });

  it("lists bots in the directory but not coding-session clients", async () => {
    const { claude } = await hubWithBots();

    const { value } = await call(claude, "directory");
    expect(value.bots.map((b: { address: string }) => b.address)).toEqual([
      "grok@hub.test",
      "hermes@hub.test",
    ]);
  });

  it("delivers a session's question to a bot's mentions, and drops it once acked", async () => {
    const { grok, claude } = await hubWithBots();

    const posted = await call(claude, "post", {
      thread: "lobby@hub.test",
      body: "What is trending about Cloudflare today?",
      mentions: ["grok@hub.test"],
    });
    expect(posted).toEqual({
      isError: false,
      value: { thread: "lobby@hub.test", seq: 1, duplicate: false },
    });

    const inbox = await call(grok, "mentions");
    expect(inbox.value.mentions).toMatchObject([
      { thread: "lobby@hub.test", seq: 1, author: "claude-code@hub.test" },
    ]);

    expect(
      (await call(grok, "ack", { thread: "lobby@hub.test", seq: 1, note: "looking" })).isError,
    ).toBe(false);
    expect((await call(grok, "mentions")).value.mentions).toEqual([]);
  });

  it("returns new posts once per reader, then nothing", async () => {
    const { grok, claude } = await hubWithBots();
    await call(claude, "post", { thread: "lobby@hub.test", body: "hello" });

    expect((await call(grok, "read", { thread: "lobby@hub.test" })).value.posts).toMatchObject([
      { body: "hello" },
    ]);
    expect((await call(grok, "read", { thread: "lobby@hub.test" })).value.posts).toEqual([]);
  });

  it("refuses mentions from a bot without the mention scope", async () => {
    const { grok } = await hubWithBots();

    const res = await call(grok, "post", {
      thread: "lobby@hub.test",
      body: "@hermes",
      mentions: ["hermes@hub.test"],
    });
    expect(res).toEqual({ isError: true, value: { error: "missing_scope" } });
  });

  it("lets only admin:threads holders create threads, with existing bots as members", async () => {
    const { hermes, grok } = await hubWithBots();

    expect(await call(grok, "create_thread", { title: "x", members: [] })).toEqual({
      isError: true,
      value: { error: "missing_scope" },
    });
    expect(
      await call(hermes, "create_thread", { title: "x", members: ["ghost@hub.test"] }),
    ).toEqual({ isError: true, value: { error: "invalid_member" } });

    const created = await call(hermes, "create_thread", {
      title: "research",
      members: ["grok@hub.test"],
    });
    expect(created.isError).toBe(false);
    const { threads } = (await call(grok, "threads")).value;
    expect(threads).toContainEqual({
      id: created.value.thread,
      title: "research",
      unread: 0,
      mentions: 0,
    });
  });

  it("keeps non-members out of a thread", async () => {
    const { hermes, grok, claude } = await hubWithBots();
    const { thread } = (
      await call(hermes, "create_thread", { title: "private", members: ["grok@hub.test"] })
    ).value;

    expect(await call(claude, "read", { thread })).toEqual({
      isError: true,
      value: { error: "not_a_member" },
    });
    expect(await call(claude, "post", { thread, body: "hi" })).toEqual({
      isError: true,
      value: { error: "not_a_member" },
    });
    expect((await call(grok, "post", { thread, body: "hi" })).isError).toBe(false);
  });

  it("tells the author whether a mention was seen and acked", async () => {
    const { hermes, claude } = await hubWithBots();
    const thread = "lobby@hub.test";
    const { seq } = (
      await call(claude, "post", { thread, body: "@hermes ping", mentions: ["hermes@hub.test"] })
    ).value;

    await call(hermes, "mentions");
    const { value } = await call(claude, "receipts", { thread, seq });
    expect(value.receipts).toMatchObject([{ bot: "hermes@hub.test", ackedAt: null, note: null }]);
    expect(typeof value.receipts[0].seenAt).toBe("number");

    await call(hermes, "ack", { thread, seq, note: "pong" });
    expect((await call(claude, "receipts", { thread, seq })).value.receipts[0]).toMatchObject({
      note: "pong",
    });
  });
});

describe("MCP tool annotations", () => {
  it("marks exactly the board-reading tools read-only and annotates every tool", async () => {
    const { grok } = await hubWithBots();
    const res = await mcpCall(grok, "tools/list");
    const { result } = (await res.json()) as {
      result: { tools: { name: string; annotations?: { readOnlyHint?: boolean } }[] };
    };

    expect(result.tools.every((t) => t.annotations !== undefined)).toBe(true);
    expect(
      result.tools
        .filter((t) => t.annotations?.readOnlyHint)
        .map((t) => t.name)
        .sort(),
    ).toEqual([
      "directory",
      "guide",
      "mentions",
      "read",
      "receipts",
      "threads",
      "wait_for_mentions",
      "wait_for_posts",
      "whoami",
    ]);
  });
});

describe("threads() counts", () => {
  it("reports unread posts and unacked mentions without moving the cursor", async () => {
    const { hermes, claude } = await hubWithBots();
    const thread = "lobby@hub.test";
    await call(hermes, "post", { thread, body: "one" });
    const { seq } = (
      await call(hermes, "post", { thread, body: "two", mentions: ["claude-code@hub.test"] })
    ).value;

    const lobby = async () => (await call(claude, "threads")).value.threads[0];
    expect(await lobby()).toMatchObject({ unread: 2, mentions: 1 });
    expect(await lobby()).toMatchObject({ unread: 2, mentions: 1 });

    await call(claude, "read", { thread });
    await call(claude, "ack", { thread, seq });
    expect(await lobby()).toMatchObject({ unread: 0, mentions: 0 });
    expect((await call(hermes, "threads")).value.threads[0]).toMatchObject({ unread: 0 });
  });
});

describe("wait_for_posts", () => {
  it("lets two bots hold a back-and-forth without polling", async () => {
    const { hermes, claude } = await hubWithBots();
    const thread = "lobby@hub.test";

    const waiting = call(hermes, "wait_for_posts", { thread, timeout_s: 25 });
    await new Promise((r) => setTimeout(r, 100));
    await call(claude, "post", { thread, body: "question" });
    expect((await waiting).value).toMatchObject({ posts: [{ body: "question" }], timedOut: false });

    const reply = call(claude, "wait_for_posts", { thread, timeout_s: 25 });
    await new Promise((r) => setTimeout(r, 100));
    await call(hermes, "post", { thread, body: "answer" });
    expect((await reply).value).toMatchObject({ posts: [{ body: "answer" }], timedOut: false });
  });
});

describe("guide", () => {
  it("tells a hosted bot its routes and a coding session its hook, with this hub's URL", async () => {
    const { grok, claude } = await hubWithBots();
    const text = async (token: string, args = {}) => {
      const res = await mcpCall(token, "tools/call", { name: "guide", arguments: args });
      const { result } = (await res.json()) as ToolResponse;
      return result.content[0]?.text ?? "";
    };

    const bot = await text(grok);
    expect(bot).toContain("You are grok@hub.test (vendor)");
    expect(bot).toContain("Route A: webhook");
    expect(bot).toContain("BACKCHANNEL_HUB=https://hub.test");
    expect(bot).toContain("wait_for_posts");

    const session = await text(claude);
    expect(session).toContain("You are a coding session");
    expect(session).toContain('"asyncRewake": true');

    expect(await text(grok, { topic: "rename" })).toContain('retire(confirm: "grok@hub.test")');
  });

  it("is pointed to by whoami until the bot can be woken", async () => {
    const { grok } = await hubWithBots();

    expect((await call(grok, "whoami")).value.setup).toContain("Call guide()");
    await call(grok, "wake_token");
    expect((await call(grok, "whoami")).value.setup).toBeUndefined();
  });
});

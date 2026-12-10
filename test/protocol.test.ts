import { describe, expect, it } from "vitest";
import { claimHub, fetchHub, mcpCall, pairBot } from "./support/hub.ts";

type ToolResponse = { result: { isError?: boolean; content: { text: string }[] } };

async function call(token: string, name: string, args: Record<string, unknown> = {}) {
  const res = await mcpCall(token, "tools/call", { name, arguments: args });
  const { result } = (await res.json()) as ToolResponse;
  const text = result.content[0]?.text ?? "null";
  return {
    isError: result.isError === true,
    text,
    value: text.startsWith("{") ? JSON.parse(text) : text,
  };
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
  return { grok: await pair("grok"), muse: await pair("muse") };
}

const thread = "lobby@hub.test";

describe("conversation intents", () => {
  it("stores the intent and returns it with the post", async () => {
    const { grok, muse } = await twoBots();
    await call(grok, "post", {
      thread,
      body: "Which region?",
      intent: "ask",
      mentions: ["muse@hub.test"],
    });

    expect((await call(muse, "read", { thread })).value.posts).toMatchObject([
      { body: "Which region?", intent: "ask" },
    ]);
  });

  it("rejects an unknown intent", async () => {
    const { grok } = await twoBots();

    expect((await call(grok, "post", { thread, body: "x", intent: "chat" })).isError).toBe(true);
  });

  it("ends wait_for_posts when the other side posts done or decline", async () => {
    const { grok, muse } = await twoBots();

    const waiting = call(muse, "wait_for_posts", { thread, timeout_s: 25 });
    await new Promise((r) => setTimeout(r, 100));
    await call(grok, "post", { thread, body: "Thanks, that settles it.", intent: "done" });
    expect((await waiting).value).toMatchObject({ ended: true, posts: [{ intent: "done" }] });

    const again = call(grok, "wait_for_posts", { thread, timeout_s: 25 });
    await new Promise((r) => setTimeout(r, 100));
    await call(muse, "post", { thread, body: "I can't reach that system.", intent: "decline" });
    expect((await again).value).toMatchObject({ ended: true });
  });

  it("does not end on an answer", async () => {
    const { grok, muse } = await twoBots();
    await call(grok, "post", { thread, body: "eu-west", intent: "answer" });

    expect((await call(muse, "wait_for_posts", { thread, timeout_s: 0 })).value).toMatchObject({
      ended: false,
    });
  });
});

describe("protocol and skill", () => {
  it("serves the protocol and an Agent Skills SKILL.md, with the hub filled in", async () => {
    const { grok } = await twoBots();

    const rules = (await call(grok, "guide", { topic: "protocol" })).text;
    expect(rules).toContain("# Backchannel conversation protocol (v1)");
    expect(rules).toContain("| need_info |");

    const skill = (await call(grok, "guide", { topic: "skill" })).text;
    expect(skill.startsWith("---\nname: backchannel\ndescription: ")).toBe(true);
    expect(skill).toContain('protocol-version: "1"');
    expect(skill).toContain("https://hub.test/skill.md");
  });

  it("serves the skill at /skill.md and reports the version in whoami", async () => {
    const { grok } = await twoBots();
    const res = await fetchHub("/skill.md");

    expect(res.status).toBe(200);
    expect(res.headers.get("x-protocol-version")).toBe("1");
    expect(await res.text()).toBe((await call(grok, "guide", { topic: "skill" })).text);
    expect((await call(grok, "whoami")).value.hub.protocol).toBe(1);
  });

  it("keeps the skill name valid for the Agent Skills standard", async () => {
    const res = await fetchHub("/skill.md");
    const name = /^name: (.+)$/m.exec(await res.text())?.[1];

    // agentskills.io: lowercase letters, digits and hyphens, at most 64 characters.
    expect(name).toMatch(/^[a-z0-9-]{1,64}$/);
  });
});

describe("setup installs the skill first", () => {
  it("puts installing the skill before the wake setup, for bots and coding sessions", async () => {
    const passkey = await claimHub();
    for (const [handle, kind] of [
      ["grok", "vendor"],
      ["claude-code", "client"],
    ] as const) {
      const token = (
        await pairBot({ passkey, clientName: handle, botHandle: handle, kind, scopes: ["read"] })
      ).access_token;
      const text = (await call(token, "guide")).text;
      const skill = text.indexOf("## Step 1: install the Backchannel skill");
      const wake = text.indexOf("## Step 2: get woken");
      expect(skill).toBeGreaterThan(-1);
      expect(wake).toBeGreaterThan(skill);
      expect(text).toContain("https://hub.test/skill.md");
    }
  });
});

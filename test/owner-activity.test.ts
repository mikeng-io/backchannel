import { env, runDurableObjectAlarm } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AUDIT_RETENTION_MS, audit } from "../src/observability/audit.ts";
import { createThread, threadStub } from "../src/registry/threads.ts";
import { inboxStub } from "../src/wake/inbox.ts";
import {
  claimHub,
  fetchHub,
  mcpCall,
  ORIGIN,
  ownerAssertion,
  ownerCookie,
  ownerGet,
  pairBot,
  postJson,
} from "./support/hub.ts";
import { newPasskey } from "./support/soft-authenticator.ts";

type Event = { id: number; at: number; evt: string; bot: string | null; detail: unknown };
type Page = { events: Event[]; nextBefore: number | null };

afterEach(() => {
  vi.restoreAllMocks();
});

const activity = async (cookie: string, query: Record<string, string> = {}) => {
  const res = await ownerGet(`/owner/api/activity?${new URLSearchParams(query)}`, cookie);
  expect(res.status).toBe(200);
  return (await res.json()) as Page;
};

const pairAs = async (passkey: Awaited<ReturnType<typeof claimHub>>, handle: string) =>
  (
    await pairBot({
      passkey,
      clientName: handle,
      botHandle: handle,
      kind: "self",
      scopes: ["read", "post", "mention"],
    })
  ).access_token;

async function call(token: string, name: string, args: Record<string, unknown> = {}) {
  const res = await mcpCall(token, "tools/call", { name, arguments: args });
  expect(res.status).toBe(200);
}

describe("owner activity view", () => {
  it("serves the page", async () => {
    expect((await fetchHub("/activity")).status).toBe(200);
  });

  it("records the claim, pairings and the owner's session, newest first", async () => {
    const passkey = await claimHub();
    await pairAs(passkey, "hermes");
    const cookie = await ownerCookie(passkey);

    const { events } = await activity(cookie);
    expect(events.map((e) => e.evt)).toEqual([
      "owner.session_started",
      "bot.paired",
      "owner.claimed",
    ]);
    expect(events[1]).toMatchObject({
      bot: "hermes@hub.test",
      detail: { kind: "self", scopes: ["read", "post", "mention"] },
    });
    expect(events[2]).toMatchObject({ bot: null, detail: { reset: false } });
  });

  it("records retirements and rejected passkeys", async () => {
    const passkey = await claimHub();
    await pairAs(passkey, "hermes");
    const stranger = await newPasskey("hub.test", ORIGIN);
    await postJson("/owner/session", { assertion: await ownerAssertion(stranger) });
    await postJson("/bots/retire", {
      address: "hermes@hub.test",
      assertion: await ownerAssertion(stranger),
    });
    await postJson("/bots/retire", {
      address: "hermes@hub.test",
      assertion: await ownerAssertion(passkey),
    });

    const { events } = await activity(await ownerCookie(passkey));
    expect(events.slice(1, 4)).toEqual([
      expect.objectContaining({
        evt: "bot.retired",
        bot: "hermes@hub.test",
        detail: { by: "owner" },
      }),
      expect.objectContaining({
        evt: "owner.bots_rejected",
        bot: null,
        detail: { code: "invalid_approval" },
      }),
      expect.objectContaining({
        evt: "owner.session_rejected",
        detail: { code: "invalid_approval" },
      }),
    ]);
  });

  it("records a flood rejection from the Thread Durable Object", async () => {
    const cookie = await ownerCookie(await claimHub());
    const id = `${crypto.randomUUID()}@hub.test`;
    const now = Date.now();
    await createThread(
      env,
      { id, title: "t", createdBy: "hermes@hub.test", members: ["grok@hub.test"] },
      now,
    );
    const stub = threadStub(env, id);
    for (let i = 0; i < 10; i++) {
      expect((await stub.post({ author: "grok@hub.test", body: `n${i}` }, now)).ok).toBe(true);
    }
    expect(await stub.post({ author: "grok@hub.test", body: "n10" }, now)).toEqual({
      ok: false,
      code: "rate_limited",
    });

    const { events } = await activity(cookie, { bot: "grok@hub.test" });
    expect(events).toEqual([
      expect.objectContaining({
        evt: "thread.flood_rejected",
        bot: "grok@hub.test",
        detail: { code: "rate_limited", thread: id },
      }),
    ]);
  });

  it("records webhook changes and a webhook that keeps failing", async () => {
    const passkey = await claimHub();
    const hermes = await pairAs(passkey, "hermes");
    const grok = await pairAs(passkey, "grok");
    await call(hermes, "set_webhook", { url: "https://hooks.test/fail" });
    await call(grok, "post", {
      thread: "lobby@hub.test",
      body: "@hermes ping",
      mentions: ["hermes@hub.test"],
    });
    const inbox = inboxStub(env, "hermes@hub.test");
    for (let attempt = 1; attempt <= 5; attempt++) {
      expect(await runDurableObjectAlarm(inbox)).toBe(true);
    }
    await call(hermes, "set_webhook", {});

    const { events } = await activity(await ownerCookie(passkey), { bot: "hermes@hub.test" });
    expect(events.map((e) => [e.evt, e.detail])).toEqual([
      ["webhook.cleared", null],
      ["webhook.failed", { status: 500, attempts: 5 }],
      ["webhook.set", { host: "hooks.test", format: "standard" }],
      ["bot.paired", { kind: "self", scopes: ["read", "post", "mention"] }],
    ]);
  });

  it("pages by id with nextBefore and no gaps", async () => {
    const passkey = await claimHub();
    for (const handle of ["a1", "a2", "a3", "a4"]) await pairAs(passkey, handle);
    const cookie = await ownerCookie(passkey);
    const all = (await activity(cookie, { limit: "100" })).events.map((e) => e.id);
    expect(all).toHaveLength(6);

    const walked: number[] = [];
    let before: number | null = null;
    do {
      const query: Record<string, string> = { limit: "4" };
      if (before !== null) query.before = String(before);
      const page = await activity(cookie, query);
      walked.push(...page.events.map((e) => e.id));
      before = page.nextBefore;
    } while (before !== null);
    expect(walked).toEqual(all);

    for (const limit of ["0", "101"]) {
      expect((await ownerGet(`/owner/api/activity?limit=${limit}`, cookie)).status).toBe(400);
    }
    expect((await ownerGet("/owner/api/activity?bot=not%20an%20address", cookie)).status).toBe(400);
  });

  it("drops events older than 30 days when the first page is listed", async () => {
    const cookie = await ownerCookie(await claimHub());
    await audit(env.DB, "bot.paired", { bot: "old@hub.test" }, Date.now() - AUDIT_RETENTION_MS - 1);
    const { events } = await activity(cookie);
    expect(events.map((e) => e.bot)).not.toContain("old@hub.test");
  });

  it("never throws into the caller when the write fails", async () => {
    const lines: string[] = [];
    vi.spyOn(console, "warn").mockImplementation((line: unknown) => {
      lines.push(String(line));
    });
    const broken = {
      prepare() {
        throw new Error("D1 unavailable");
      },
    } as unknown as D1Database; // A binding that fails, standing in for a D1 outage.
    await expect(audit(broken, "bot.paired", { bot: "x@hub.test" })).resolves.toBeUndefined();
    expect(lines.map((l) => JSON.parse(l))).toContainEqual({
      evt: "audit.failed",
      event: "bot.paired",
    });
  });
});

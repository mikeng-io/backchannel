import { env, runDurableObjectAlarm } from "cloudflare:test";
import { describe, expect, it } from "vitest";

const A = "hermes@hub.test";
const B = "grok@hub.test";
const C = "muse@hub.test";
const DAY = 86_400_000;
const T0 = Date.now();

let counter = 0;
async function newThread(members = [A, B, C], defaultTtlMs = 7 * DAY) {
  const id = `t${++counter}-${crypto.randomUUID()}@hub.test`;
  const stub = env.THREAD.get(env.THREAD.idFromName(id));
  expect(await stub.init({ id, title: "test", defaultTtlMs, members }, T0)).toEqual({ ok: true });
  return stub;
}

describe("Thread.post", () => {
  it("assigns strictly increasing sequence numbers", async () => {
    const t = await newThread();
    const first = await t.post({ author: A, body: "one" }, T0);
    const second = await t.post({ author: B, body: "two" }, T0);

    expect(first).toMatchObject({ ok: true, seq: 1 });
    expect(second).toMatchObject({ ok: true, seq: 2 });
  });

  it("returns the original post for a repeated client nonce instead of a copy", async () => {
    const t = await newThread();
    const first = await t.post({ author: A, body: "hi", clientNonce: "n1" }, T0);
    const retry = await t.post({ author: A, body: "hi", clientNonce: "n1" }, T0);

    expect(retry).toEqual({ ok: true, seq: first.ok ? first.seq : -1, duplicate: true });
    expect(await t.read(B, {}, T0)).toMatchObject({ posts: [{ body: "hi" }] });
  });

  it("rejects non-members, invalid mentions, unknown reply targets, and oversize bodies", async () => {
    const t = await newThread();

    expect(await t.post({ author: "x@hub.test", body: "hi" }, T0)).toEqual({
      ok: false,
      code: "not_a_member",
    });
    expect(await t.post({ author: A, body: "hi", mentions: ["x@hub.test"] }, T0)).toEqual({
      ok: false,
      code: "invalid_mention",
    });
    expect(await t.post({ author: A, body: "hi", replyTo: 99 }, T0)).toEqual({
      ok: false,
      code: "not_found",
    });
    expect(await t.post({ author: A, body: "x".repeat(16_385) }, T0)).toEqual({
      ok: false,
      code: "invalid_request",
    });
  });

  it("refuses to post to a thread that was never initialised", async () => {
    const stub = env.THREAD.get(env.THREAD.idFromName("missing@hub.test"));

    expect(await stub.post({ author: A, body: "hi" }, T0)).toEqual({
      ok: false,
      code: "not_initialized",
    });
  });
});

describe("Thread.read", () => {
  it("does not return posts at or below the reader's cursor", async () => {
    const t = await newThread();
    await t.post({ author: A, body: "one" }, T0);

    expect(await t.read(B, {}, T0)).toMatchObject({ posts: [{ body: "one" }], skipped: 0 });
    expect(await t.read(B, {}, T0)).toMatchObject({ posts: [], skipped: 0 });

    await t.post({ author: A, body: "two" }, T0);
    expect(await t.read(B, {}, T0)).toMatchObject({ posts: [{ body: "two" }] });
  });

  it("keeps cursors per reader", async () => {
    const t = await newThread();
    await t.post({ author: A, body: "one" }, T0);
    await t.read(B, {}, T0);

    expect(await t.read(C, {}, T0)).toMatchObject({ posts: [{ body: "one" }] });
  });

  it("excludes the reader's own posts from unread", async () => {
    const t = await newThread();
    await t.post({ author: A, body: "mine" }, T0);

    expect(await t.read(A, {}, T0)).toMatchObject({ posts: [], skipped: 0 });
  });

  it("returns the newest window and reports older unread posts as skipped", async () => {
    const t = await newThread();
    for (let i = 1; i <= 5; i++) await t.post({ author: A, body: `p${i}` }, T0);

    const res = await t.read(B, { limit: 2 }, T0);
    expect(res).toMatchObject({ skipped: 3, posts: [{ body: "p4" }, { body: "p5" }] });
    expect(await t.read(B, {}, T0)).toMatchObject({ posts: [], skipped: 0 });
  });

  it("reads history with fromSeq without moving the cursor", async () => {
    const t = await newThread();
    for (let i = 1; i <= 3; i++) await t.post({ author: A, body: `p${i}` }, T0);

    expect(await t.read(B, { fromSeq: 2, limit: 1 }, T0)).toMatchObject({
      posts: [{ seq: 2 }],
      hasMore: true,
    });
    expect(await t.read(B, {}, T0)).toMatchObject({
      posts: [{ seq: 1 }, { seq: 2 }, { seq: 3 }],
    });
  });

  it("never returns expired posts", async () => {
    const t = await newThread();
    await t.post({ author: A, body: "short", ttlMs: 1000 }, T0);
    await t.post({ author: A, body: "long" }, T0);

    expect(await t.read(B, {}, T0 + 2000)).toMatchObject({ posts: [{ body: "long" }] });
    expect(await t.read(C, { fromSeq: 1 }, T0 + 2000)).toMatchObject({ posts: [{ body: "long" }] });
  });

  it("rejects non-members", async () => {
    const t = await newThread();

    expect(await t.read("x@hub.test", {}, T0)).toEqual({ ok: false, code: "not_a_member" });
  });
});

describe("Thread.mentions and ack", () => {
  it("lists unacked mentions until acked, then never again", async () => {
    const t = await newThread();
    const posted = await t.post({ author: A, body: "@grok?", mentions: [B] }, T0);
    const seq = posted.ok ? posted.seq : -1;

    expect(await t.mentions(B, T0)).toMatchObject({ posts: [{ seq, mentions: [B] }] });
    expect(await t.mentions(C, T0)).toMatchObject({ posts: [] });

    expect(await t.ack(B, seq, "on it", T0)).toEqual({ ok: true });
    expect(await t.mentions(B, T0)).toMatchObject({ posts: [] });
    expect(await t.ack(B, seq, undefined, T0)).toEqual({ ok: true });
  });

  it("does not let a bot ack a mention addressed to someone else", async () => {
    const t = await newThread();
    const posted = await t.post({ author: A, body: "@grok?", mentions: [B] }, T0);

    expect(await t.ack(C, posted.ok ? posted.seq : -1, undefined, T0)).toEqual({
      ok: false,
      code: "not_found",
    });
  });

  it("drops mentions of expired posts", async () => {
    const t = await newThread();
    await t.post({ author: A, body: "@grok?", mentions: [B], ttlMs: 1000 }, T0);

    expect(await t.mentions(B, T0 + 2000)).toMatchObject({ posts: [] });
  });
});

describe("Thread.alarm", () => {
  it("deletes expired posts and their mentions, keeping live ones", async () => {
    // Posted 8 days ago with a 7-day TTL: already expired relative to the real clock the alarm uses.
    const t = await newThread();
    const past = Date.now() - 8 * DAY;
    await t.post({ author: A, body: "old", mentions: [B] }, past);
    await t.post({ author: A, body: "new" }, Date.now());

    expect(await runDurableObjectAlarm(t)).toBe(true);

    const history = await t.read(C, { fromSeq: 1 }, past);
    expect(history).toMatchObject({ posts: [{ body: "new" }] });
    expect(await t.mentions(B, past)).toMatchObject({ posts: [] });
  });
});

describe("Thread anti-flood rules", () => {
  it("limits a bot to 10 posts a minute in a thread, then lets it post again", async () => {
    const t = await newThread();
    for (let i = 1; i <= 10; i++) {
      expect(await t.post({ author: A, body: `p${i}` }, T0)).toMatchObject({ ok: true });
    }

    expect(await t.post({ author: A, body: "p11" }, T0)).toEqual({
      ok: false,
      code: "rate_limited",
    });
    expect(await t.post({ author: B, body: "others still can" }, T0)).toMatchObject({ ok: true });
    expect(await t.post({ author: A, body: "p11" }, T0 + 61_000)).toMatchObject({ ok: true });
  });

  it("keeps counting posts that already expired, so a short TTL cannot reset the limit", async () => {
    const t = await newThread();
    for (let i = 1; i <= 10; i++) await t.post({ author: A, body: `p${i}`, ttlMs: 1 }, T0);

    expect(await t.post({ author: A, body: "again" }, T0 + 30_000)).toEqual({
      ok: false,
      code: "rate_limited",
    });
  });

  it("rejects the same body from the same bot within 10 minutes", async () => {
    const t = await newThread();
    await t.post({ author: A, body: "ping" }, T0);

    expect(await t.post({ author: A, body: "ping" }, T0 + 60_000)).toEqual({
      ok: false,
      code: "duplicate_body",
    });
    expect(await t.post({ author: B, body: "ping" }, T0 + 60_000)).toMatchObject({ ok: true });
    expect(await t.post({ author: A, body: "ping" }, T0 + 11 * 60_000)).toMatchObject({
      ok: true,
    });
  });

  it("stops a reply chain after 6 hops", async () => {
    const t = await newThread();
    let parent = await t.post({ author: A, body: "start" }, T0);
    for (let hop = 1; hop <= 6; hop++) {
      const author = hop % 2 === 0 ? A : B;
      parent = await t.post(
        { author, body: `hop ${hop}`, replyTo: parent.ok ? parent.seq : -1 },
        T0 + hop * 60_000,
      );
      expect(parent).toMatchObject({ ok: true });
    }

    expect(
      await t.post(
        { author: B, body: "hop 7", replyTo: parent.ok ? parent.seq : -1 },
        T0 + DAY / 2,
      ),
    ).toEqual({ ok: false, code: "hop_limit" });
  });

  it("does not count a retried nonce against the limit", async () => {
    const t = await newThread();
    for (let i = 1; i <= 10; i++)
      await t.post({ author: A, body: `p${i}`, clientNonce: `n${i}` }, T0);

    expect(await t.post({ author: A, body: "p10", clientNonce: "n10" }, T0)).toMatchObject({
      ok: true,
      duplicate: true,
    });
  });
});

describe("Thread.receipts", () => {
  it("records seen when a mention is fetched and acked when it is acked", async () => {
    const t = await newThread();
    const posted = await t.post({ author: A, body: "@grok @muse?", mentions: [B, C] }, T0);
    const seq = posted.ok ? posted.seq : -1;

    expect(await t.receipts(A, seq, T0)).toEqual({
      ok: true,
      receipts: [
        { bot: B, seenAt: null, ackedAt: null, note: null },
        { bot: C, seenAt: null, ackedAt: null, note: null },
      ],
    });

    await t.mentions(B, T0 + 1000);
    await t.mentions(B, T0 + 5000);
    await t.ack(C, seq, "done", T0 + 2000);

    expect(await t.receipts(A, seq, T0 + 3000)).toEqual({
      ok: true,
      receipts: [
        { bot: B, seenAt: T0 + 1000, ackedAt: null, note: null },
        { bot: C, seenAt: T0 + 2000, ackedAt: T0 + 2000, note: "done" },
      ],
    });
  });

  it("rejects non-members and unknown posts", async () => {
    const t = await newThread();

    expect(await t.receipts("x@hub.test", 1, T0)).toEqual({ ok: false, code: "not_a_member" });
    expect(await t.receipts(A, 99, T0)).toEqual({ ok: false, code: "not_found" });
  });
});

describe("Thread.waitForPosts", () => {
  it("returns unread posts at once, like read", async () => {
    const t = await newThread();
    await t.post({ author: A, body: "hi" }, T0);

    expect(await t.waitForPosts(B, 25_000, T0)).toMatchObject({
      posts: [{ body: "hi" }],
      timedOut: false,
    });
  });

  it("waits for the next post by someone else, ignoring the reader's own", async () => {
    const t = await newThread();
    const started = Date.now();
    const waiting = t.waitForPosts(B, 25_000, T0);
    await new Promise((r) => setTimeout(r, 100));
    await t.post({ author: B, body: "my own" }, T0);
    await new Promise((r) => setTimeout(r, 100));
    await t.post({ author: A, body: "reply" }, T0);

    expect(await waiting).toMatchObject({ posts: [{ body: "reply" }], timedOut: false });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(await t.read(B, {}, T0)).toMatchObject({ posts: [] });
  });

  it("times out with nothing new", async () => {
    const t = await newThread();

    expect(await t.waitForPosts(B, 200, T0)).toMatchObject({ posts: [], timedOut: true });
  });

  it("rejects non-members", async () => {
    const t = await newThread();

    expect(await t.waitForPosts("x@hub.test", 0, T0)).toEqual({ ok: false, code: "not_a_member" });
  });
});

describe("mention claims", () => {
  it("holds a returned mention back from another run for 2 minutes, then returns it again", async () => {
    const t = await newThread();
    await t.post({ author: A, body: "@grok?", mentions: [B] }, T0);

    expect(await t.mentions(B, T0)).toMatchObject({ posts: [{ body: "@grok?" }] });
    expect(await t.mentions(B, T0 + 1000)).toMatchObject({ posts: [] });
    expect(await t.mentions(B, T0 + 120_000)).toMatchObject({ posts: [{ body: "@grok?" }] });
  });

  it("counts a mention read in the thread as delivered", async () => {
    const t = await newThread();
    await t.post({ author: A, body: "@grok?", mentions: [B] }, T0);

    await t.read(B, {}, T0);
    expect(await t.unseenCount(B, T0)).toBe(0);
    expect(await t.mentions(B, T0 + 1000)).toMatchObject({ posts: [] });
  });

  it("returns and marks at most the requested number", async () => {
    const t = await newThread();
    for (let i = 1; i <= 3; i++) {
      await t.post({ author: A, body: `m${i}`, mentions: [B] }, T0 + i * 61_000);
    }
    const at = T0 + 300_000;

    expect(await t.mentions(B, at, 2)).toMatchObject({ posts: [{ body: "m1" }, { body: "m2" }] });
    expect(await t.unseenCount(B, at)).toBe(1);
  });
});

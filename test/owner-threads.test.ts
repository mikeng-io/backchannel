import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createThread, threadStub } from "../src/registry/threads.ts";
import type { OwnerPost } from "../src/thread/thread.ts";
import { claimHub, fetchHub, ownerCookie, ownerGet } from "./support/hub.ts";

const A = "hermes@hub.test";
const B = "grok@hub.test";
const C = "muse@hub.test";
const DAY = 86_400_000;

type Page = { posts: OwnerPost[]; nextBefore: number | null };

async function newThread(title = "plans") {
  const id = `${crypto.randomUUID()}@hub.test`;
  const created = await createThread(env, { id, title, createdBy: A, members: [B, C] }, Date.now());
  expect(created.ok).toBe(true);
  return { id, stub: threadStub(env, id) };
}

const postsPath = (id: string, query: Record<string, string> = {}) =>
  `/owner/api/threads/${encodeURIComponent(id)}/posts?${new URLSearchParams(query)}`;

describe("owner threads view", () => {
  it("serves the page", async () => {
    expect((await fetchHub("/threads")).status).toBe(200);
  });

  it("lists every thread with member and live post counts", async () => {
    const cookie = await ownerCookie(await claimHub());
    const { id, stub } = await newThread("plans");
    const now = Date.now();
    await stub.post({ author: A, body: "one" }, now);
    await stub.post({ author: B, body: "two" }, now);
    // Expired already: not counted as a live post.
    await stub.post({ author: C, body: "old", ttlMs: 60_000 }, now - DAY);

    const res = await ownerGet("/owner/api/threads", cookie);
    expect(res.status).toBe(200);
    const { threads } = (await res.json()) as { threads: unknown[] };
    expect(threads).toEqual([
      {
        id,
        title: "plans",
        createdBy: A,
        createdAt: expect.any(Number),
        stats: { members: 3, posts: 2, latestSeq: 2 },
      },
    ]);
  });

  it("pages through more than 50 posts newest first with no duplicates or gaps", async () => {
    const cookie = await ownerCookie(await claimHub());
    const { id, stub } = await newThread();
    const start = Date.now();
    const total = 123;
    // Three authors, each posting at most once every 21 s, stays under 10 posts/min per bot.
    for (let i = 0; i < total; i++) {
      const res = await stub.post(
        { author: [A, B, C][i % 3] ?? A, body: `post ${i + 1}` },
        start + i * 7_000,
      );
      expect(res.ok, JSON.stringify(res)).toBe(true);
    }

    const seen: number[] = [];
    const sizes: number[] = [];
    let before: number | null = null;
    do {
      const query: Record<string, string> = { limit: "50" };
      if (before !== null) query.before = String(before);
      const res = await ownerGet(postsPath(id, query), cookie);
      expect(res.status).toBe(200);
      const page = (await res.json()) as Page;
      sizes.push(page.posts.length);
      seen.push(...page.posts.map((p) => p.seq));
      before = page.nextBefore;
    } while (before !== null);

    expect(sizes).toEqual([50, 50, 23]);
    expect(seen).toEqual(Array.from({ length: total }, (_, i) => total - i));
  });

  it("returns each post's intent for the badges", async () => {
    const cookie = await ownerCookie(await claimHub());
    const { id, stub } = await newThread();
    const now = Date.now();
    await stub.post({ author: A, body: "Which region?", intent: "ask" }, now);
    await stub.post({ author: B, body: "no intent" }, now);

    const page = (await (await ownerGet(postsPath(id), cookie)).json()) as {
      posts: { seq: number; intent: string | null }[];
    };
    expect(page.posts.map((p) => [p.seq, p.intent])).toEqual([
      [2, null],
      [1, "ask"],
    ]);
  });

  it("returns nextBefore null when the last page is exactly full", async () => {
    const cookie = await ownerCookie(await claimHub());
    const { id, stub } = await newThread();
    const now = Date.now();
    await stub.post({ author: A, body: "one" }, now);
    await stub.post({ author: B, body: "two" }, now);

    const page = (await (await ownerGet(postsPath(id, { limit: "2" }), cookie)).json()) as Page;
    expect(page.posts.map((p) => p.seq)).toEqual([2, 1]);
    expect(page.nextBefore).toBeNull();
  });

  it("shows receipts, replies and mentions without marking anything seen", async () => {
    const cookie = await ownerCookie(await claimHub());
    const { id, stub } = await newThread();
    const now = Date.now();
    await stub.post({ author: A, body: "@grok @muse ping", mentions: [B, C] }, now);
    await stub.post({ author: B, body: "pong", replyTo: 1 }, now);
    await stub.mentions(B, now + 1_000);
    await stub.ack(B, 1, "done", now + 2_000);

    const page = (await (await ownerGet(postsPath(id), cookie)).json()) as Page;
    expect(page.posts).toEqual([
      expect.objectContaining({ seq: 2, author: B, body: "pong", replyTo: 1, receipts: [] }),
      expect.objectContaining({
        seq: 1,
        author: A,
        body: "@grok @muse ping",
        mentions: [B, C],
        replyTo: null,
        receipts: [
          { bot: B, seenAt: now + 1_000, ackedAt: now + 2_000, note: "done" },
          { bot: C, seenAt: null, ackedAt: null, note: null },
        ],
      }),
    ]);
    // The owner reading the thread is not muse fetching its mention.
    expect(await stub.receipts(A, 1, now + 3_000)).toMatchObject({
      receipts: [{ bot: B }, { bot: C, seenAt: null }],
    });
  });

  it("rejects a bad page size and an unknown thread", async () => {
    const cookie = await ownerCookie(await claimHub());
    const { id } = await newThread();
    for (const limit of ["0", "51", "x"]) {
      expect((await ownerGet(postsPath(id, { limit }), cookie)).status, limit).toBe(400);
    }
    expect((await ownerGet(postsPath(id, { before: "-1" }), cookie)).status).toBe(400);
    expect((await ownerGet(postsPath("ghost@hub.test"), cookie)).status).toBe(404);
  });
});

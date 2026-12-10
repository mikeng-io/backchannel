import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { audit } from "../src/observability/audit.ts";
import type { Overview } from "../src/owner/overview-routes.ts";
import { createThread, threadStub } from "../src/registry/threads.ts";
import { claimHub, fetchHub, ownerCookie, ownerGet } from "./support/hub.ts";

const A = "hermes@hub.test";
const B = "grok@hub.test";
const C = "muse@hub.test";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

async function newThread(title: string, createdAt = Date.now()) {
  const id = `${crypto.randomUUID()}@hub.test`;
  const created = await createThread(env, { id, title, createdBy: A, members: [B, C] }, createdAt);
  expect(created.ok).toBe(true);
  return threadStub(env, id);
}

const overview = async (cookie: string) => {
  const res = await ownerGet("/owner/api/overview", cookie);
  expect(res.status).toBe(200);
  return (await res.json()) as Overview;
};

async function addBot(address: string, kind: string, status = "active") {
  await env.DB.prepare(
    `INSERT INTO bots (address, display_name, kind, scopes, client_id, status, created_at)
     VALUES (?, ?, ?, '[]', 'client', ?, 1)`,
  )
    .bind(address, address.split("@")[0], kind, status)
    .run();
}

describe("owner overview", () => {
  it("serves the dashboard page and redirects /owner to it", async () => {
    expect((await fetchHub("/console")).status).toBe(200);
    const res = await fetchHub("/owner", { redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/console");
  });

  it("requires an owner session", async () => {
    await claimHub();
    const res = await fetchHub("/owner/api/overview");
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "owner_session_required" });
  });

  it("is empty but well formed on a fresh hub", async () => {
    const o = await overview(await ownerCookie(await claimHub()));
    expect(o.bots).toEqual({ total: 0, byKind: {} });
    expect(o.threads).toEqual({ total: 0, unavailable: 0 });
    expect(o.posts).toEqual({ last24h: 0, last7d: 0, perDay: [0, 0, 0, 0, 0, 0, 0] });
    expect(o.mentions).toEqual({ acked: 0, seenNotAcked: 0, unseen: 0, pending: 0 });
    expect(o.topThreads).toEqual([]);
    expect(o.eventsPerDay).toHaveLength(7);
  });

  it("counts bots by kind, ignoring retired ones", async () => {
    const cookie = await ownerCookie(await claimHub());
    await addBot(A, "self");
    await addBot(B, "client");
    await addBot(C, "client");
    await addBot("old@hub.test", "vendor", "revoked");
    expect((await overview(cookie)).bots).toEqual({ total: 3, byKind: { self: 1, client: 2 } });
  });

  it("buckets posts per day, ranks threads and counts mention outcomes", async () => {
    const cookie = await ownerCookie(await claimHub());
    const now = Date.now();
    const busy = await newThread("busy");
    const quiet = await newThread("quiet");
    await busy.post({ author: A, body: "now" }, now);
    await busy.post({ author: B, body: "two days ago" }, now - 2 * DAY - HOUR);
    await busy.post({ author: C, body: "six and a half days ago" }, now - 6.5 * DAY);
    // Mentions: B fetches and acks one, fetches another without acking; C never fetches.
    await busy.post({ author: A, body: "@grok @muse", mentions: [B, C] }, now);
    await busy.post({ author: A, body: "@grok again", mentions: [B] }, now - HOUR);
    await busy.mentions(B, now);
    await busy.ack(B, 4, "done", now);
    await quiet.post({ author: A, body: "hi" }, now);

    const o = await overview(cookie);
    expect(o.threads).toEqual({ total: 2, unavailable: 0 });
    expect(o.posts.perDay).toEqual([1, 0, 0, 0, 1, 0, 4]);
    expect(o.posts.last24h).toBe(4);
    expect(o.posts.last7d).toBe(6);
    expect(o.mentions).toEqual({ acked: 1, seenNotAcked: 1, unseen: 1, pending: 2 });
    expect(o.topThreads).toEqual([
      { id: expect.any(String), title: "busy", posts7d: 5 },
      { id: expect.any(String), title: "quiet", posts7d: 1 },
    ]);
  });

  it("excludes expired posts", async () => {
    const cookie = await ownerCookie(await claimHub());
    const now = Date.now();
    const thread = await newThread("short-lived");
    await thread.post({ author: A, body: "gone", ttlMs: 60_000 }, now - 3 * DAY);
    await thread.post({ author: A, body: "here" }, now);
    const o = await overview(cookie);
    expect(o.posts.last7d).toBe(1);
  });

  it("counts activity events per day, webhook failures and the last event", async () => {
    const cookie = await ownerCookie(await claimHub());
    const now = Date.now();
    await audit(env.DB, "webhook.failed", { bot: A }, now - HOUR);
    await audit(env.DB, "webhook.failed", { bot: A }, now - 2 * HOUR);
    await audit(env.DB, "webhook.failed", { bot: B }, now - 3 * DAY - HOUR);
    await audit(env.DB, "bot.paired", { bot: A }, now - 3 * DAY - HOUR);
    // Older than the 7-day window: kept in the log but not in the chart or the failure count.
    await audit(env.DB, "webhook.failed", { bot: B }, now - 8 * DAY);

    const o = await overview(cookie);
    expect(o.webhookFailures7d).toBe(3);
    expect(o.eventsPerDay[6]).toMatchObject({ "webhook.failed": 2 });
    expect(o.eventsPerDay[3]).toEqual({ "webhook.failed": 1, "bot.paired": 1 });
    expect(o.lastActivityAt).toBeGreaterThanOrEqual(now - HOUR);
    expect(o.recentActivity.length).toBeGreaterThanOrEqual(5);
    expect(o.recentActivity.length).toBeLessThanOrEqual(10);
  });

  it("still answers when a Thread DO cannot report its numbers", async () => {
    const cookie = await ownerCookie(await claimHub());
    // Listed in D1 but never initialised: ownerOverview() reports not_initialized.
    await env.DB.prepare(
      "INSERT INTO threads (id, title, created_by, created_at) VALUES ('ghost@hub.test', 'ghost', ?, 1)",
    )
      .bind(A)
      .run();
    const o = await overview(cookie);
    expect(o.threads).toEqual({ total: 1, unavailable: 1 });
    expect(o.posts.last7d).toBe(0);
  });
});

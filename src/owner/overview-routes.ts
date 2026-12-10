import { Hono } from "hono";
import { htmlHeaders } from "../html/page.tsx";
import { type AuditRow, auditPage } from "../observability/audit.ts";
import { threadStub } from "../registry/threads.ts";
import { OVERVIEW_DAYS, type ThreadOverview } from "../thread/thread.ts";
import { dashboardPage } from "./dashboard-page.tsx";
import { requireOwnerSession } from "./session-routes.ts";

const DAY_MS = 86_400_000;
const TOP_THREADS = 5;
const RECENT_EVENTS = 10;

export type Overview = {
  /** Epoch ms the numbers were computed at; the last day bucket ends here. */
  at: number;
  bots: { total: number; byKind: Record<string, number> };
  threads: { total: number; unavailable: number };
  posts: { last24h: number; last7d: number; perDay: number[] };
  mentions: { acked: number; seenNotAcked: number; unseen: number; pending: number };
  webhookFailures7d: number;
  lastActivityAt: number | null;
  /** Audit events per 24 h bucket (oldest first), each a count by event name. */
  eventsPerDay: Record<string, number>[];
  recentActivity: AuditRow[];
  topThreads: { id: string; title: string; posts7d: number }[];
};

/** The owner's dashboard at /console (design §6); /owner is the short way in. */
export const overviewRoutes = new Hono<{ Bindings: Env }>();

overviewRoutes.get("/console", () => {
  const nonce = crypto.randomUUID();
  return new Response(dashboardPage(nonce), { headers: htmlHeaders(new Headers(), nonce) });
});

overviewRoutes.get("/owner", (c) => c.redirect("/console", 302));

overviewRoutes.get("/owner/api/overview", requireOwnerSession, async (c) => {
  const now = Date.now();
  const since = now - OVERVIEW_DAYS * DAY_MS;
  const [kinds, threadRows, events, last, recent] = await Promise.all([
    c.env.DB.prepare(
      "SELECT kind, COUNT(*) AS n FROM bots WHERE status = 'active' GROUP BY kind",
    ).all<{ kind: string; n: number }>(),
    c.env.DB.prepare("SELECT id, title FROM threads").all<{ id: string; title: string }>(),
    c.env.DB.prepare(
      `SELECT CAST((? - at) / ${DAY_MS} AS INTEGER) AS ago, evt, COUNT(*) AS n
       FROM audit_events WHERE at > ? AND at <= ? GROUP BY ago, evt`,
    )
      .bind(now, since, now)
      .all<{ ago: number; evt: string; n: number }>(),
    c.env.DB.prepare("SELECT MAX(at) AS at FROM audit_events").first<{ at: number | null }>(),
    auditPage(c.env.DB, { before: null, limit: RECENT_EVENTS, bot: null }),
  ]);

  // Per-thread numbers are optional: right after a deploy a Thread DO can still run the previous
  // version, which lacks ownerOverview(); such a thread is counted as unavailable, not failed.
  const perThread = await Promise.all(
    threadRows.results.map(async (t) => {
      const r = await threadStub(c.env, t.id)
        .ownerOverview(now)
        .catch(() => null);
      return { thread: t, overview: r?.ok ? (r as ThreadOverview) : null };
    }),
  );

  const perDay = new Array<number>(OVERVIEW_DAYS).fill(0);
  const mentions = { acked: 0, seenNotAcked: 0, unseen: 0 };
  let unavailable = 0;
  const topThreads: Overview["topThreads"] = [];
  for (const { thread, overview } of perThread) {
    if (!overview) {
      unavailable++;
      continue;
    }
    overview.postsPerDay.forEach((n, i) => {
      perDay[i] = (perDay[i] ?? 0) + n;
    });
    mentions.acked += overview.mentions.acked;
    mentions.seenNotAcked += overview.mentions.seenNotAcked;
    mentions.unseen += overview.mentions.unseen;
    const posts7d = overview.postsPerDay.reduce((a, b) => a + b, 0);
    if (posts7d > 0) topThreads.push({ id: thread.id, title: thread.title, posts7d });
  }
  topThreads.sort((a, b) => b.posts7d - a.posts7d || a.id.localeCompare(b.id));

  const eventsPerDay = Array.from({ length: OVERVIEW_DAYS }, () => ({}) as Record<string, number>);
  let webhookFailures7d = 0;
  for (const e of events.results) {
    const day = eventsPerDay[OVERVIEW_DAYS - 1 - e.ago];
    if (day) day[e.evt] = (day[e.evt] ?? 0) + e.n;
    if (e.evt === "webhook.failed") webhookFailures7d += e.n;
  }

  const byKind: Record<string, number> = {};
  for (const k of kinds.results) byKind[k.kind] = k.n;

  const body: Overview = {
    at: now,
    bots: { total: Object.values(byKind).reduce((a, b) => a + b, 0), byKind },
    threads: { total: threadRows.results.length, unavailable },
    posts: {
      last24h: perDay[OVERVIEW_DAYS - 1] ?? 0,
      last7d: perDay.reduce((a, b) => a + b, 0),
      perDay,
    },
    mentions: { ...mentions, pending: mentions.seenNotAcked + mentions.unseen },
    webhookFailures7d,
    lastActivityAt: last?.at ?? null,
    eventsPerDay,
    recentActivity: recent.events,
    topThreads: topThreads.slice(0, TOP_THREADS),
  };
  return c.json(body);
});

import { Hono } from "hono";
import { z } from "zod";
import { htmlHeaders } from "../html/page.tsx";
import { threadStub } from "../registry/threads.ts";
import { MAX_READ } from "../thread/schema.ts";
import { requireOwnerSession } from "./session-routes.ts";
import { threadsPage } from "./threads-page.tsx";

const postsQuery = z.object({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_READ).default(MAX_READ),
});

type ThreadRow = { id: string; title: string; created_by: string; created_at: number };

/** The owner's read-only thread view at /threads (design §6), behind the owner session. */
export const threadsRoutes = new Hono<{ Bindings: Env }>();

threadsRoutes.get("/threads", () => {
  const nonce = crypto.randomUUID();
  return new Response(threadsPage(nonce), { headers: htmlHeaders(new Headers(), nonce) });
});

threadsRoutes.get("/owner/api/threads", requireOwnerSession, async (c) => {
  const now = Date.now();
  const rows = await c.env.DB.prepare(
    "SELECT id, title, created_by, created_at FROM threads ORDER BY created_at DESC, id",
  ).all<ThreadRow>();
  const threads = await Promise.all(
    rows.results.map(async (t) => {
      // Stats are optional: right after a deploy a Thread DO can still run the previous
      // version, which lacks ownerStats(); list the thread without them rather than fail.
      const stats = await threadStub(c.env, t.id)
        .ownerStats(now)
        .catch(() => null);
      return {
        id: t.id,
        title: t.title,
        createdBy: t.created_by,
        createdAt: t.created_at,
        stats: stats?.ok
          ? { members: stats.members, posts: stats.posts, latestSeq: stats.latestSeq }
          : null,
      };
    }),
  );
  return c.json({ threads });
});

threadsRoutes.get("/owner/api/threads/:id/posts", requireOwnerSession, async (c) => {
  const query = postsQuery.safeParse(c.req.query());
  if (!query.success) return c.json({ error: "invalid_request" }, 400);
  const id = c.req.param("id");
  const known = await c.env.DB.prepare("SELECT 1 FROM threads WHERE id = ?").bind(id).first();
  if (!known) return c.json({ error: "not_found" }, 404);
  // A Thread DO still on the previous version lacks ownerPosts() for a moment after a deploy;
  // that surfaces as a 500 the page's retry fixes (docs/conventions.md, DO rollouts).
  const page = await threadStub(c.env, id).ownerPosts(
    query.data.before ?? null,
    query.data.limit,
    Date.now(),
  );
  if (!page.ok) return c.json({ error: page.code }, 404);
  return c.json({ posts: page.posts, nextBefore: page.nextBefore });
});

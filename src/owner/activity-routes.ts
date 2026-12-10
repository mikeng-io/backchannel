import { Hono } from "hono";
import { z } from "zod";
import { htmlHeaders } from "../html/page.tsx";
import { auditPage, pruneAudit } from "../observability/audit.ts";
import { address } from "../thread/schema.ts";
import { activityPage } from "./activity-page.tsx";
import { requireOwnerSession } from "./session-routes.ts";

const activityQuery = z.object({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  bot: address.optional(),
});

/** The owner's activity log at /activity (design §18), behind the owner session. */
export const activityRoutes = new Hono<{ Bindings: Env }>();

activityRoutes.get("/activity", () => {
  const nonce = crypto.randomUUID();
  return new Response(activityPage(nonce), { headers: htmlHeaders(new Headers(), nonce) });
});

activityRoutes.get("/owner/api/activity", requireOwnerSession, async (c) => {
  const query = activityQuery.safeParse(c.req.query());
  if (!query.success) {
    return c.json(
      { error: "invalid_request", message: "Filter by a full bot address, like muse@host." },
      400,
    );
  }
  const { before, limit, bot } = query.data;
  // Opening the page (the first page) is when old rows matter least and pruning is cheapest.
  if (before === undefined) await pruneAudit(c.env.DB, Date.now()).run();
  return c.json(await auditPage(c.env.DB, { before: before ?? null, limit, bot: bot ?? null }));
});

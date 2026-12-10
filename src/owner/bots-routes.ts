import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { Hono } from "hono";
import { z } from "zod";
import { htmlHeaders } from "../html/page.tsx";
import { audit } from "../observability/audit.ts";
import { logEvent } from "../observability/log.ts";
import { type EnvWithOAuth, retireAddress } from "../registry/retire.ts";
import { address } from "../thread/schema.ts";
import { botsPage } from "./bots-page.tsx";
import { relyingParty } from "./claim.ts";
import { issueApprovalOptions, verifyOwnerApproval } from "./passkey.ts";
import { requireOwnerSession, sameOriginJson } from "./session-routes.ts";

// Only the envelope is checked here; simplewebauthn validates the rest and the signature.
const assertion = z.looseObject({ id: z.string().max(1024), response: z.looseObject({}) });

type BotRow = { address: string; display_name: string; kind: string; created_at: number };

/** Every active bot, coding sessions included: the owner sees all of them. */
async function activeBots(db: D1Database) {
  const rows = await db
    .prepare(
      "SELECT address, display_name, kind, created_at FROM bots WHERE status = 'active' ORDER BY address",
    )
    .all<BotRow>();
  return rows.results.map((r) => ({
    address: r.address,
    displayName: r.display_name,
    kind: r.kind,
    createdAt: r.created_at,
  }));
}

const rejected = () =>
  Response.json(
    { error: "invalid_approval", message: "The passkey could not be verified. Try again." },
    { status: 401 },
  );

/**
 * The owner's bot list at /bots (design §6). Listing needs the owner session; each retire takes a
 * fresh owner passkey assertion in the request, session or not.
 */
export const botsRoutes = new Hono<{ Bindings: EnvWithOAuth }>();

botsRoutes.get("/bots", () => {
  const nonce = crypto.randomUUID();
  return new Response(botsPage(nonce), { headers: htmlHeaders(new Headers(), nonce) });
});

botsRoutes.post("/bots/passkey-options", async (c) =>
  c.json(await issueApprovalOptions(c.env.DB, relyingParty(c.req.url), Date.now())),
);

botsRoutes.get("/owner/api/bots", requireOwnerSession, async (c) =>
  c.json({ bots: await activeBots(c.env.DB) }),
);

botsRoutes.post("/bots/retire", sameOriginJson, async (c) => {
  const parsed = z
    .object({ address, assertion })
    .safeParse(await c.req.json().catch(() => undefined));
  if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
  const now = Date.now();
  const response = parsed.data.assertion as unknown as AuthenticationResponseJSON;
  if (!(await verifyOwnerApproval(c.env.DB, relyingParty(c.req.url), response, now))) {
    logEvent("warn", "owner.bots_rejected", { code: "invalid_approval" });
    await audit(c.env.DB, "owner.bots_rejected", { code: "invalid_approval" }, now);
    return rejected();
  }
  const known = await c.env.DB.prepare("SELECT 1 FROM bots WHERE address = ?")
    .bind(parsed.data.address)
    .first();
  if (!known) return c.json({ error: "not_found", message: "No such bot." }, 404);
  await retireAddress(c.env, parsed.data.address, now);
  logEvent("info", "bot.retired", { bot: parsed.data.address, by: "owner" });
  await audit(c.env.DB, "bot.retired", { bot: parsed.data.address, by: "owner" });
  return c.json({ retired: parsed.data.address, bots: await activeBots(c.env.DB) });
});

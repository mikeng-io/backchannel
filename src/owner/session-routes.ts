import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { Hono, type MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { z } from "zod";
import { audit } from "../observability/audit.ts";
import { logEvent } from "../observability/log.ts";
import { relyingParty } from "./claim.ts";
import { verifyOwnerApproval } from "./passkey.ts";
import {
  clearedSessionCookie,
  endSession,
  isSession,
  SESSION_COOKIE,
  startSession,
} from "./session.ts";

// Only the envelope is checked here; simplewebauthn validates the rest and the signature.
const assertion = z.looseObject({ id: z.string().max(1024), response: z.looseObject({}) });

const reject = (path: string, code: string) => logEvent("warn", "owner.rejected", { code, path });

/** Owner JSON endpoints: a valid `__Host-bc_owner` session cookie (design §6). */
export const requireOwnerSession: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  if (!(await isSession(c.env.DB, getCookie(c, SESSION_COOKIE), Date.now()))) {
    reject(c.req.path, "owner_session_required");
    return c.json({ error: "owner_session_required" }, 401);
  }
  return next();
};

/**
 * State-changing owner POSTs: a JSON body and, when the browser sends one, an Origin equal to the
 * hub's. A cross-site form cannot send application/json, so with SameSite=Strict this is a second
 * CSRF defence, not the only one.
 */
export const sameOriginJson: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  const type = c.req.header("content-type") ?? "";
  if (!/^application\/json\s*(;|$)/i.test(type)) {
    reject(c.req.path, "invalid_request");
    return c.json({ error: "invalid_request" }, 415);
  }
  const origin = c.req.header("origin");
  if (origin !== undefined && origin !== new URL(c.req.url).origin) {
    reject(c.req.path, "invalid_origin");
    return c.json({ error: "invalid_origin" }, 403);
  }
  return next();
};

export const sessionRoutes = new Hono<{ Bindings: Env }>();

sessionRoutes.post("/owner/session", sameOriginJson, async (c) => {
  const parsed = z.object({ assertion }).safeParse(await c.req.json().catch(() => undefined));
  if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
  const now = Date.now();
  const response = parsed.data.assertion as unknown as AuthenticationResponseJSON;
  if (!(await verifyOwnerApproval(c.env.DB, relyingParty(c.req.url), response, now))) {
    logEvent("warn", "owner.session_rejected", { code: "invalid_approval" });
    await audit(c.env.DB, "owner.session_rejected", { code: "invalid_approval" }, now);
    return c.json(
      { error: "invalid_approval", message: "The passkey could not be verified. Try again." },
      401,
    );
  }
  const setCookie = await startSession(c.env.DB, now);
  logEvent("info", "owner.session_started", {});
  await audit(c.env.DB, "owner.session_started", {}, now);
  c.header("Set-Cookie", setCookie);
  c.header("Cache-Control", "no-store");
  return c.json({ session: true });
});

sessionRoutes.post("/owner/logout", sameOriginJson, async (c) => {
  await endSession(c.env.DB, getCookie(c, SESSION_COOKIE));
  c.header("Set-Cookie", clearedSessionCookie);
  return c.json({ session: false });
});

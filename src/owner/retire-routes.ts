import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { Hono } from "hono";
import { z } from "zod";
import { htmlHeaders } from "../html/page.tsx";
import { audit } from "../observability/audit.ts";
import { logEvent } from "../observability/log.ts";
import {
  consumeRetireRequest,
  type EnvWithOAuth,
  findRetireRequest,
  retireAddress,
} from "../registry/retire.ts";
import { relyingParty } from "./claim.ts";
import { issueApprovalOptions, verifyOwnerApproval } from "./passkey.ts";
import { retirePage } from "./retire-page.tsx";

const code = z.string().min(16).max(64);

const approval = z.object({
  code,
  assertion: z.looseObject({ id: z.string().max(1024), response: z.looseObject({}) }),
});

export const retireRoutes = new Hono<{ Bindings: EnvWithOAuth }>();

retireRoutes.get("/retire", () => {
  const nonce = crypto.randomUUID();
  return new Response(retirePage(nonce), {
    headers: htmlHeaders(new Headers(), nonce),
  });
});

retireRoutes.post("/retire/details", async (c) => {
  const parsed = z.object({ code }).safeParse(await c.req.json().catch(() => undefined));
  const request = parsed.success
    ? await findRetireRequest(c.env.DB, parsed.data.code, Date.now())
    : null;
  if (!request) return c.json({ error: "not_found" }, 404);
  return c.json({ address: request.address, requestedBy: request.requestedBy });
});

retireRoutes.post("/retire/passkey-options", async (c) =>
  c.json(await issueApprovalOptions(c.env.DB, relyingParty(c.req.url), Date.now())),
);

retireRoutes.post("/retire", async (c) => {
  const parsed = approval.safeParse(await c.req.json().catch(() => undefined));
  if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
  const now = Date.now();
  // Only the envelope is validated above; simplewebauthn validates the rest and the signature.
  const assertion = parsed.data.assertion as unknown as AuthenticationResponseJSON;
  if (!(await verifyOwnerApproval(c.env.DB, relyingParty(c.req.url), assertion, now))) {
    logEvent("warn", "retire.rejected", { code: "invalid_approval" });
    await audit(c.env.DB, "retire.rejected", { code: "invalid_approval" }, now);
    return c.json(
      { error: "invalid_approval", message: "The passkey could not be verified. Try again." },
      401,
    );
  }
  const request = await consumeRetireRequest(c.env.DB, parsed.data.code, now);
  if (!request) {
    logEvent("warn", "retire.rejected", { code: "not_found" });
    return c.json(
      { error: "not_found", message: "This link has expired or was already used." },
      404,
    );
  }
  await retireAddress(c.env, request.address, now);
  const retired = { bot: request.address, by: "owner", requestedBy: request.requestedBy };
  logEvent("info", "bot.retired", retired);
  await audit(c.env.DB, "bot.retired", retired);
  return c.json({ retired: request.address });
});

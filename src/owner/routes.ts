import type { RegistrationResponseJSON } from "@simplewebauthn/server";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { completeClaim, issueRegistrationOptions, type RelyingParty, setupGate } from "./claim.ts";
import { checkSetupCode } from "./setup-code.ts";
import { claimedPage, contentSecurityPolicy, setupPage } from "./setup-page.ts";

type Env = { Bindings: Cloudflare.Env };

const setupCodeBody = z.object({ setupCode: z.string().min(1).max(256) });

// Shape of PublicKeyCredential.toJSON() for a registration. Unknown fields pass through to the
// library, which performs the cryptographic validation.
const registrationResponse = z.looseObject({
  id: z.string().max(1024),
  rawId: z.string().max(1024),
  type: z.literal("public-key"),
  response: z.looseObject({
    clientDataJSON: z.string().max(16_384),
    attestationObject: z.string().max(65_536),
    transports: z.array(z.string()).optional(),
  }),
  clientExtensionResults: z.looseObject({}),
});

const verifyBody = setupCodeBody.extend({ response: registrationResponse });

function relyingParty(c: Context<Env>): RelyingParty {
  const url = new URL(c.req.url);
  return { id: url.hostname, origin: url.origin };
}

const fail = (c: Context<Env>, status: 400 | 401 | 409 | 503, error: string) =>
  c.json({ error }, status);

const codeStatus = { invalid_setup_code: 401, setup_not_configured: 503 } as const;

export const ownerRoutes = new Hono<Env>();

ownerRoutes.get("/setup", async (c) => {
  const nonce = crypto.randomUUID();
  const gate = await setupGate(c.env.DB, c.env.RESET_OWNER);
  c.header("Content-Security-Policy", contentSecurityPolicy(nonce));
  c.header("Referrer-Policy", "no-referrer");
  c.header("Cache-Control", "no-store");
  return gate.open ? c.html(setupPage(nonce, gate.reset)) : c.html(claimedPage(nonce), 410);
});

ownerRoutes.post("/setup/options", async (c) => {
  const body = setupCodeBody.safeParse(await c.req.json().catch(() => undefined));
  if (!body.success) return fail(c, 400, "invalid_request");

  const gate = await setupGate(c.env.DB, c.env.RESET_OWNER);
  if (!gate.open) return fail(c, 409, "already_claimed");

  const code = await checkSetupCode(c.env.SETUP_CODE, body.data.setupCode);
  if (!code.ok) return fail(c, codeStatus[code.code], code.code);

  return c.json(await issueRegistrationOptions(c.env.DB, relyingParty(c), Date.now()));
});

ownerRoutes.post("/setup/verify", async (c) => {
  const body = verifyBody.safeParse(await c.req.json().catch(() => undefined));
  if (!body.success) return fail(c, 400, "invalid_request");

  const gate = await setupGate(c.env.DB, c.env.RESET_OWNER);
  if (!gate.open) return fail(c, 409, "already_claimed");

  const code = await checkSetupCode(c.env.SETUP_CODE, body.data.setupCode);
  if (!code.ok) return fail(c, codeStatus[code.code], code.code);

  // Validated above for shape; simplewebauthn validates the contents.
  const response = body.data.response as RegistrationResponseJSON;
  const result = await completeClaim(c.env.DB, relyingParty(c), response, gate.reset, Date.now());
  if (!result.ok) return fail(c, result.code === "already_claimed" ? 409 : 400, result.code);

  console.info(JSON.stringify({ evt: "owner.claimed", reset: gate.reset }));
  return c.json({ claimed: true }, 201);
});

import {
  AuthorizationError,
  CimdFetchError,
  type OAuthHelpers,
} from "@cloudflare/workers-oauth-provider";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { Hono } from "hono";
import { z } from "zod";
import { htmlHeaders } from "../html/page.tsx";
import { audit } from "../observability/audit.ts";
import { logEvent } from "../observability/log.ts";
import { relyingParty } from "../owner/claim.ts";
import { issueApprovalOptions, verifyOwnerApproval } from "../owner/passkey.ts";
import {
  allowedScopes,
  botHandle,
  botKind,
  pairBot,
  SCOPES,
  suggestHandle,
} from "../registry/bots.ts";
import { revokeGrants } from "../registry/retire.ts";
import { joinLobby } from "../registry/threads.ts";
import { consentPage } from "./consent-page.tsx";
import { pairingErrorPage } from "./error-page.tsx";

type Env = { Bindings: Cloudflare.Env & { OAUTH_PROVIDER: OAuthHelpers } };

// Only the envelope is checked here. Browsers and passkey managers add fields of their own
// (userHandle, authenticatorAttachment, …) and simplewebauthn validates everything that matters.
const assertion = z.looseObject({
  id: z.string().max(1024),
  response: z.looseObject({}),
});

const decision = z.discriminatedUnion("decision", [
  z.object({ decision: z.literal("deny"), handle: z.string().max(256) }),
  z.object({
    decision: z.literal("approve"),
    handle: z.string().max(256),
    botHandle,
    kind: botKind,
    scopes: z.array(z.enum(SCOPES)).min(1),
    assertion,
  }),
]);

const errorPage = (message: string, status: number) => {
  const nonce = crypto.randomUUID();
  return new Response(pairingErrorPage(nonce, message), {
    status,
    headers: htmlHeaders(new Headers(), nonce),
  });
};

/**
 * The app identified itself with a metadata URL (CIMD) that this hub could not load. Some sites
 * block requests from Cloudflare, where the hub runs: chatgpt.com answers Codex's document with
 * 403. Registering with the hub directly (DCR) avoids the fetch.
 */
function cimdFailureMessage(err: CimdFetchError): string {
  return `This app could not be verified: the hub could not load its identity document ${err.metadataUrl} (${err.detail}). Some sites block requests from Cloudflare, where this hub runs. Connect the app again so that it registers with the hub directly instead. For Codex: codex mcp login <server name> --oauth-client-registration dcr`;
}

async function isClaimed(db: D1Database): Promise<boolean> {
  return (await db.prepare("SELECT 1 FROM owner").first()) !== null;
}

export const pairingRoutes = new Hono<Env>();

pairingRoutes.onError((err) => {
  if (err instanceof AuthorizationError) logEvent("warn", "authorize.error", { code: err.code });
  if (err instanceof CimdFetchError) {
    logEvent("warn", "authorize.error", {
      code: "cimd_fetch_failed",
      client: err.metadataUrl,
      detail: err.detail,
    });
  }
  if (err instanceof AuthorizationError && err.redirectTo) {
    return Response.redirect(err.redirectTo, 302);
  }
  if (err instanceof AuthorizationError) return errorPage(err.description, 400);
  if (err instanceof CimdFetchError) return errorPage(cimdFailureMessage(err), 400);
  throw err;
});

pairingRoutes.get("/authorize", async (c) => {
  if (!(await isClaimed(c.env.DB))) {
    return errorPage("This Backchannel has no owner yet. Claim it at /setup first.", 409);
  }
  const oauth = c.env.OAUTH_PROVIDER;
  const request = await oauth.parseAuthRequest(c.req.raw);
  const details = await oauth.describeConsent(request);
  const consent = await oauth.beginConsent(request);
  const nonce = crypto.randomUUID();
  const hubDomain = new URL(c.req.url).hostname;
  return new Response(
    consentPage(nonce, details, consent.handle, suggestHandle(details.clientName), hubDomain),
    { headers: htmlHeaders(consent.headers, nonce) },
  );
});

pairingRoutes.post("/authorize/passkey-options", async (c) => {
  if (!(await isClaimed(c.env.DB))) {
    logEvent("warn", "authorize.rejected", { code: "not_claimed" });
    return c.json({ error: "not_claimed" }, 409);
  }
  return c.json(await issueApprovalOptions(c.env.DB, relyingParty(c.req.url), Date.now()));
});

pairingRoutes.post("/authorize", async (c) => {
  const body = decision.safeParse(await c.req.json().catch(() => undefined));
  if (!body.success) {
    // Field paths only, never values: they can include the passkey assertion.
    const fields = [...new Set(body.error.issues.map((i) => i.path.join(".") || "(body)"))];
    logEvent("warn", "authorize.invalid_request", { fields });
    return c.json(
      {
        error: "invalid_request",
        message: `The approval was rejected (fields: ${fields.join(", ")}).`,
      },
      400,
    );
  }
  const oauth = c.env.OAUTH_PROVIDER;

  if (body.data.decision === "deny") {
    const denied = await oauth.denyConsent(c.req.raw, body.data.handle);
    logEvent("info", "bot.pairing_denied", { client: denied.request.clientId });
    await audit(c.env.DB, "bot.pairing_denied", { client: denied.request.clientId });
    return Response.json({ redirectTo: denied.redirectTo }, { headers: denied.headers });
  }

  const { handle, kind, scopes } = body.data;
  const rp = relyingParty(c.req.url);
  // Only the envelope is validated above; simplewebauthn validates the full structure and the
  // signature, rejecting anything malformed.
  const response = body.data.assertion as unknown as AuthenticationResponseJSON;
  if (!(await verifyOwnerApproval(c.env.DB, rp, response, Date.now()))) {
    logEvent("warn", "authorize.rejected", { code: "invalid_approval" });
    await audit(c.env.DB, "authorize.rejected", { code: "invalid_approval" });
    return c.json(
      { error: "invalid_approval", message: "The passkey could not be verified. Try again." },
      401,
    );
  }

  const granted = allowedScopes(kind, scopes);
  const approved = await oauth.approveConsent(c.req.raw, handle, { scope: granted });
  const client = await oauth.lookupClient(approved.request.clientId);
  const address = `${body.data.botHandle}@${rp.id}`;
  await pairBot(
    c.env.DB,
    {
      address,
      displayName: client?.clientName?.trim() || body.data.botHandle,
      kind,
      scopes: granted,
      clientId: approved.request.clientId,
    },
    Date.now(),
  );
  await joinLobby(c.env, rp.id, address, Date.now());
  const { redirectTo } = await oauth.completeAuthorization({
    request: approved.request,
    userId: address,
    metadata: {},
    scope: approved.request.scope,
    props: { bot: address, clientId: approved.request.clientId },
    revokeExistingGrants: true,
  });
  // revokeExistingGrants only covers this client's earlier grants. Re-pairing moves the address
  // to this client, so every other client's grant for it goes too.
  await revokeGrants(oauth, address, approved.request.clientId);
  logEvent("info", "bot.paired", { bot: address, kind, scopes: granted });
  await audit(c.env.DB, "bot.paired", { bot: address, kind, scopes: granted });
  return Response.json({ redirectTo }, { headers: approved.headers });
});

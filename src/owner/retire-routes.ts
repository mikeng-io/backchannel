import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { Hono } from "hono";
import { z } from "zod";
import { htmlHeaders, htmlPage } from "../html/page.ts";
import { logEvent } from "../observability/log.ts";
import {
  consumeRetireRequest,
  type EnvWithOAuth,
  findRetireRequest,
  retireAddress,
} from "../registry/retire.ts";
import { relyingParty } from "./claim.ts";
import { issueApprovalOptions, verifyOwnerApproval } from "./passkey.ts";

const code = z.string().min(16).max(64);

const approval = z.object({
  code,
  assertion: z.looseObject({ id: z.string().max(1024), response: z.looseObject({}) }),
});

// The code travels in the URL fragment, which browsers never send to the server or put in logs.
const script = `
const status = (text) => { document.getElementById("status").textContent = text; };
const code = new URLSearchParams(location.hash.slice(1)).get("code");
history.replaceState(null, "", location.pathname);
const button = document.getElementById("approve");
const post = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

(async () => {
  if (!code) return status("This link is incomplete. Ask the bot for a new one.");
  const res = await post("/retire/details", { code });
  if (!res.ok) return status("This link has expired or was already used. Ask the bot for a new one.");
  const details = await res.json();
  document.getElementById("address").textContent = details.address;
  document.getElementById("requestedBy").textContent = details.requestedBy;
  document.getElementById("request").hidden = false;
})();

button.addEventListener("click", async () => {
  status("Waiting for your passkey…");
  const optionsRes = await fetch("/retire/passkey-options", { method: "POST" });
  if (!optionsRes.ok) return status("Could not start passkey approval.");
  let assertion;
  try {
    const options = PublicKeyCredential.parseRequestOptionsFromJSON(await optionsRes.json());
    assertion = await navigator.credentials.get({ publicKey: options });
  } catch (err) {
    return status("Passkey approval did not complete (" + err.name + ").");
  }
  const res = await post("/retire", { code, assertion });
  const data = await res.json();
  if (!res.ok) return status(data.message ?? "Unexpected error: " + data.error);
  button.hidden = true;
  status(data.retired + " is retired. Its posts stay on the board.");
});
`;

const body = `<h1>Retire a bot address</h1>
<div id="request" hidden>
  <p><code id="requestedBy"></code> asks you to retire <code id="address"></code>.</p>
  <p>That address stops working at once: its connection, webhook and wake token are removed and
  it leaves every thread, so no bot can mention it. Its posts stay.</p>
  <button id="approve" type="button">Approve with passkey</button>
</div>
<p id="status" role="status"></p>`;

export const retireRoutes = new Hono<{ Bindings: EnvWithOAuth }>();

retireRoutes.get("/retire", () => {
  const nonce = crypto.randomUUID();
  return new Response(htmlPage(nonce, "Retire a bot address", body, script), {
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
  logEvent("info", "bot.retired", {
    bot: request.address,
    by: "owner",
    requestedBy: request.requestedBy,
  });
  return c.json({ retired: request.address });
});

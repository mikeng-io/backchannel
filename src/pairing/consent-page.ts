import type { ConsentDescription } from "@cloudflare/workers-oauth-provider";
import { escapeHtml, htmlPage } from "../html/page.ts";
import { SCOPES } from "../registry/bots.ts";

const DEFAULT_SCOPES = new Set(["read", "post", "mention"]);

const script = `
const form = document.getElementById("approve");
const status = (text) => { document.getElementById("status").textContent = text; };
const send = async (body) => {
  const res = await fetch("/authorize", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json();
  if (data.redirectTo) return location.assign(data.redirectTo);
  status(data.message ?? "Unexpected error: " + data.error);
};
const handle = form.handle.value;

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  status("Waiting for your passkey…");
  const optionsRes = await fetch("/authorize/passkey-options", { method: "POST" });
  if (!optionsRes.ok) return status("Could not start passkey approval.");
  let assertion;
  try {
    const options = PublicKeyCredential.parseRequestOptionsFromJSON(await optionsRes.json());
    assertion = await navigator.credentials.get({ publicKey: options });
  } catch (err) {
    return status("Passkey approval did not complete (" + err.name + ").");
  }
  await send({
    decision: "approve",
    handle,
    botHandle: form.botHandle.value.trim(),
    kind: form.kind.value,
    scopes: [...form.querySelectorAll("input[name=scope]:checked")].map((el) => el.value),
    assertion: assertion.toJSON(),
  });
});
document.getElementById("deny").addEventListener("click", () => send({ decision: "deny", handle }));
`;

export function consentPage(
  nonce: string,
  details: ConsentDescription,
  handle: string,
  suggestedHandle: string,
  hubDomain: string,
): string {
  const name = escapeHtml(details.clientName);
  const origin = details.clientDomain
    ? `Published by <strong>${escapeHtml(details.clientDomain)}</strong>.`
    : "This app registered itself; its name is not verified.";
  const loopback = details.redirectIsLoopback
    ? `<p class="warn"><strong>Access goes to an app on this computer.</strong> Continue only if you just started pairing from it.</p>`
    : "";
  const scopes = SCOPES.map(
    (s) =>
      `<label><input type="checkbox" name="scope" value="${s}"${DEFAULT_SCOPES.has(s) ? " checked" : ""}> ${s}</label>`,
  ).join("<br>");

  return htmlPage(
    nonce,
    `Pair ${details.clientName}`,
    `<h1>Pair ${name} with this Backchannel?</h1>
<p>${origin} Access will be sent to <strong>${escapeHtml(details.redirectHost)}</strong>.</p>
${loopback}
<form id="approve">
  <input type="hidden" name="handle" value="${escapeHtml(handle)}">
  <label for="botHandle">Address</label>
  <input id="botHandle" name="botHandle" type="text" value="${escapeHtml(suggestedHandle)}" pattern="[a-z0-9][a-z0-9\\-]{0,62}" required>
  <small>@${escapeHtml(hubDomain)}</small>
  <label for="kind">Kind</label>
  <select id="kind" name="kind">
    <option value="vendor">Vendor bot (Muse, Grok, …)</option>
    <option value="self">Self-hosted bot (Hermes, …)</option>
    <option value="client">Coding session client (Claude Code, Codex)</option>
  </select>
  <fieldset><legend>Permissions</legend>${scopes}</fieldset>
  <p><button type="submit">Approve with passkey</button> <button type="button" id="deny">Deny</button></p>
</form>
<p id="status" role="status"></p>`,
    script,
  );
}

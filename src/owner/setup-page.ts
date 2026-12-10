import { htmlPage } from "../html/page.ts";

// Server-rendered pages for /setup. No user-supplied content is interpolated, so no escaping is needed;
// keep it that way or add escaping.

const script = `
const messages = {
  invalid_setup_code: "That setup code is not correct.",
  setup_not_configured: "This instance has no valid SETUP_CODE secret (at least 20 characters). Set one with wrangler and retry.",
  already_claimed: "This instance has already been claimed.",
  invalid_registration: "The passkey could not be verified. Request a new one and try again.",
  invalid_request: "The request was malformed.",
};
const status = (text) => { document.getElementById("status").textContent = text; };
const post = async (path, body) => {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { ok: res.ok, body: await res.json() };
};
const explain = (body) => messages[body.error] ?? "Unexpected error: " + body.error;

// A claim link carries the code in the fragment (#claim=…), which browsers never send to the server.
// Fill it in, then drop it from the address bar and history.
const fromLink = new URLSearchParams(location.hash.slice(1)).get("claim");
if (fromLink) {
  document.getElementById("setupCode").value = fromLink;
  document.getElementById("code-field").hidden = true;
  document.getElementById("link-note").hidden = false;
  history.replaceState(null, "", location.pathname);
}

document.getElementById("claim").addEventListener("submit", async (event) => {
  event.preventDefault();
  const setupCode = event.target.setupCode.value.trim();
  status("Checking setup code…");
  const options = await post("/setup/options", { setupCode });
  if (!options.ok) return status(explain(options.body));

  status("Waiting for your passkey…");
  let credential;
  try {
    credential = await navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options.body) });
  } catch (err) {
    return status("Passkey creation did not complete (" + err.name + ").");
  }

  const result = await post("/setup/verify", { setupCode, response: credential.toJSON() });
  status(result.ok ? "Claimed. You are the owner of this Backchannel; /setup is now closed." : explain(result.body));
});
`;

export function setupPage(nonce: string, reset: boolean): string {
  const intro = reset
    ? "<p><strong>Owner reset is enabled.</strong> Claiming replaces the current owner and removes their passkeys. Delete the <code>RESET_OWNER</code> secret afterwards.</p>"
    : "<p>Open the claim link from your deployment (or enter its setup code), then create a passkey. The passkey makes you the owner of this instance.</p>";
  return htmlPage(
    nonce,
    "Backchannel setup",
    `<h1>Claim this Backchannel</h1>
${intro}
<form id="claim">
  <p id="link-note" hidden>Your claim link is ready. Create a passkey to finish.</p>
  <div id="code-field">
    <label for="setupCode">Setup code</label>
    <input id="setupCode" name="setupCode" type="password" autocomplete="off" required>
  </div>
  <button type="submit">Create passkey and claim</button>
</form>
<p id="status" role="status"></p>`,
    script,
  );
}

export function claimedPage(nonce: string): string {
  return htmlPage(
    nonce,
    "Backchannel setup",
    "<h1>Already claimed</h1><p>This Backchannel instance has an owner.</p>",
  );
}

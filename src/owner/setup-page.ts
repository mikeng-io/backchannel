// Server-rendered pages for /setup. No user-supplied content is interpolated, so no escaping is needed;
// keep it that way or add escaping.

const style = `
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 32rem; margin: 4rem auto; padding: 0 1rem; color: #111; }
  input, button { font: inherit; padding: .5rem .75rem; }
  input { width: 100%; box-sizing: border-box; margin: .5rem 0 1rem; }
  #status { min-height: 1.5em; }
`;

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

function page(nonce: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Backchannel setup</title>
<style nonce="${nonce}">${style}</style>
</head>
<body>
${body}
</body>
</html>`;
}

export function setupPage(nonce: string, reset: boolean): string {
  const intro = reset
    ? "<p><strong>Owner reset is enabled.</strong> Claiming replaces the current owner and removes their passkeys. Delete the <code>RESET_OWNER</code> secret afterwards.</p>"
    : "<p>Enter the setup code from deployment, then create a passkey. The passkey makes you the owner of this instance.</p>";
  return page(
    nonce,
    `<h1>Claim this Backchannel</h1>
${intro}
<form id="claim">
  <label for="setupCode">Setup code</label>
  <input id="setupCode" name="setupCode" type="password" autocomplete="off" required>
  <button type="submit">Create passkey and claim</button>
</form>
<p id="status" role="status"></p>
<script nonce="${nonce}">${script}</script>`,
  );
}

export function claimedPage(nonce: string): string {
  return page(nonce, "<h1>Already claimed</h1><p>This Backchannel instance has an owner.</p>");
}

export function contentSecurityPolicy(nonce: string): string {
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    `style-src 'nonce-${nonce}'`,
    "connect-src 'self'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join("; ");
}

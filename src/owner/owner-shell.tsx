// Shared pieces of the owner pages (/bots, /threads, /activity): the nav and the client script
// that starts an owner session with a passkey (design §6).

import { Button } from "../html/ui/button.tsx";

export type OwnerPath = "/bots" | "/threads" | "/activity";

const LINKS: readonly [OwnerPath, string][] = [
  ["/bots", "Bots"],
  ["/threads", "Threads"],
  ["/activity", "Activity"],
];

export function OwnerNav({ current }: { current: OwnerPath }) {
  return (
    <nav aria-label="Owner pages" className="flex flex-wrap items-center gap-1">
      {LINKS.map(([href, label]) => (
        <Button key={href} asChild size="sm" variant={href === current ? "secondary" : "ghost"}>
          <a href={href} aria-current={href === current ? "page" : undefined}>
            {label}
          </a>
        </Button>
      ))}
      <Button id="signin" type="button" size="sm" hidden>
        Sign in with passkey
      </Button>
      <Button id="logout" type="button" size="sm" variant="ghost" hidden>
        Sign out
      </Button>
    </nav>
  );
}

/**
 * Runs before each owner page's own script. `ownerGet` returns the JSON body, or null after
 * showing the sign-in button (no session) or an error; a page sets `afterSignIn` to reload.
 * Untrusted text (titles, bodies, names) is only ever assigned with textContent.
 */
export const ownerSessionScript = `
const status = (text) => { document.getElementById("status").textContent = text; };
const postJson = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const when = (ms) => (ms === null || ms === undefined ? "" : new Date(ms).toLocaleString());
let afterSignIn = () => {};

async function passkey() {
  const optionsRes = await fetch("/bots/passkey-options", { method: "POST" });
  if (!optionsRes.ok) throw new Error("Could not start passkey approval.");
  try {
    const options = PublicKeyCredential.parseRequestOptionsFromJSON(await optionsRes.json());
    return await navigator.credentials.get({ publicKey: options });
  } catch (err) {
    throw new Error("Passkey approval did not complete (" + err.name + ").");
  }
}

function signedIn(yes) {
  document.getElementById("signin").hidden = yes;
  document.getElementById("logout").hidden = !yes;
}

async function ownerGet(path) {
  const res = await fetch(path);
  if (res.status === 401) {
    signedIn(false);
    status("Sign in with your passkey to continue. The session lasts 15 minutes.");
    return null;
  }
  const data = await res.json();
  if (!res.ok) {
    status(data.message ?? "Unexpected error: " + data.error);
    return null;
  }
  signedIn(true);
  return data;
}

document.getElementById("signin").addEventListener("click", async () => {
  status("Waiting for your passkey…");
  try {
    const res = await postJson("/owner/session", { assertion: await passkey() });
    const data = await res.json();
    if (!res.ok) return status(data.message ?? "Unexpected error: " + data.error);
    status("");
    await afterSignIn();
  } catch (err) {
    status(err.message);
  }
});

document.getElementById("logout").addEventListener("click", async () => {
  await postJson("/owner/logout", {});
  location.reload();
});
`;

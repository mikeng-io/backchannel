// Shared pieces of the owner console (/console, /threads, /bots, /activity): the app shell with
// header, nav and theme switch; the sign-in screen; and the client script that starts an owner
// session with a passkey (design §6).

import { KeyRound } from "lucide-react";
import type { ReactNode } from "react";
import { htmlPage, ThemeToggle } from "../html/page.tsx";
import { Alert, AlertDescription, AlertTitle } from "../html/ui/alert.tsx";
import { Button } from "../html/ui/button.tsx";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../html/ui/card.tsx";
import { Skeleton } from "../html/ui/skeleton.tsx";

export type OwnerPath = "/console" | "/threads" | "/bots" | "/activity";

const LINKS: readonly [OwnerPath, string][] = [
  ["/console", "Dashboard"],
  ["/threads", "Threads"],
  ["/bots", "Bots"],
  ["/activity", "Activity"],
];

function OwnerHeader({ current }: { current: OwnerPath }) {
  return (
    <header className="sticky top-0 z-10 border-b bg-background">
      <div className="mx-auto flex w-full max-w-7xl flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2">
        <a
          href="/console"
          className="flex items-baseline gap-2 rounded-md font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          Backchannel
          <span id="hub-name" className="text-xs font-normal text-muted-foreground" />
        </a>
        <nav
          id="owner-nav"
          aria-label="Owner pages"
          hidden
          className="order-last flex w-full items-center gap-1 overflow-x-auto md:order-none md:w-auto"
        >
          {LINKS.map(([href, label]) => (
            <Button key={href} asChild size="sm" variant={href === current ? "secondary" : "ghost"}>
              <a href={href} aria-current={href === current ? "page" : undefined}>
                {label}
              </a>
            </Button>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <Button id="logout" type="button" size="sm" variant="outline" hidden>
            Sign out
          </Button>
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}

function LoadingView() {
  return (
    <div id="view-loading" className="flex flex-col gap-4" aria-busy="true">
      <Skeleton className="h-8 w-48" />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Skeleton className="h-28" />
        <Skeleton className="h-28" />
        <Skeleton className="h-28" />
      </div>
      <Skeleton className="h-64" />
    </div>
  );
}

function SignInView() {
  return (
    <div id="view-signin" hidden className="mx-auto flex w-full max-w-md flex-col gap-4 py-10">
      <Card>
        <CardHeader>
          <CardTitle>Owner console</CardTitle>
          <CardDescription>
            Sign in with the passkey you created when you claimed this Backchannel. The session
            lasts 15 minutes; changing anything still asks for your passkey again.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Alert id="signin-note" hidden>
            <AlertTitle>Signed out</AlertTitle>
            <AlertDescription id="signin-note-text" />
          </Alert>
          <Alert id="signin-error" variant="destructive" hidden>
            <AlertTitle>Sign-in failed</AlertTitle>
            <AlertDescription id="signin-error-text" />
          </Alert>
          <Button id="signin" type="button" size="lg">
            <KeyRound aria-hidden="true" />
            Sign in with passkey
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

/** A whole owner page: shell, then the page's own content, shown once a session is confirmed. */
export function ownerPage(
  nonce: string,
  title: string,
  current: OwnerPath,
  content: ReactNode,
  script: string,
  extraScripts: readonly string[] = [],
): string {
  return htmlPage(
    nonce,
    title,
    <div className="flex min-h-svh flex-col">
      <OwnerHeader current={current} />
      <main className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-4 px-4 py-6">
        <LoadingView />
        <SignInView />
        <div id="view-app" hidden className="flex flex-1 flex-col gap-4">
          <div id="error" role="alert" hidden>
            <Alert variant="destructive">
              <AlertTitle>Something went wrong</AlertTitle>
              <AlertDescription id="error-text" />
            </Alert>
          </div>
          {content}
        </div>
      </main>
    </div>,
    [...extraScripts, ownerSessionScript, script],
    "app",
  );
}

/**
 * Runs before each owner page's own script. `ownerGet` returns the JSON body, or null after
 * showing the sign-in screen (no or expired session) or an error; a page sets `afterSignIn`.
 * Untrusted text (titles, bodies, names) is only ever assigned with textContent.
 */
export const ownerSessionScript = `
const $ = (id) => document.getElementById(id);
const postJson = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const when = (ms) => (ms === null || ms === undefined ? "" : new Date(ms).toLocaleString());
const relative = (ms) => {
  const s = Math.round((ms - Date.now()) / 1000);
  const units = [["day", 86400], ["hour", 3600], ["minute", 60]];
  const fmt = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  for (const [unit, size] of units) if (Math.abs(s) >= size) return fmt.format(Math.round(s / size), unit);
  return Math.abs(s) < 10 ? "just now" : fmt.format(s, "second");
};
let afterSignIn = () => {};
let hadSession = false;
$("hub-name").textContent = location.host;

function setView(name) {
  for (const v of ["loading", "signin", "app"]) $("view-" + v).hidden = v !== name;
  $("owner-nav").hidden = name !== "app";
  $("logout").hidden = name !== "app";
}
function showError(text) {
  $("error").hidden = !text;
  $("error-text").textContent = text || "";
}
function signInMessage(id, text) {
  $(id).hidden = !text;
  $(id + "-text").textContent = text || "";
}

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

async function ownerGet(path) {
  let res;
  try {
    res = await fetch(path);
  } catch {
    showError("Could not reach the hub. Check your connection and try again.");
    setView("app");
    return null;
  }
  if (res.status === 401) {
    signInMessage("signin-note", hadSession ? "Your session ended. Sign in again to continue." : "");
    signInMessage("signin-error", "");
    setView("signin");
    $("signin").focus();
    return null;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    showError(data.message ?? "Unexpected error: " + (data.error ?? res.status));
    setView("app");
    return null;
  }
  hadSession = true;
  showError("");
  setView("app");
  return data;
}

$("signin").addEventListener("click", async () => {
  const button = $("signin");
  button.disabled = true;
  signInMessage("signin-error", "");
  try {
    const res = await postJson("/owner/session", { assertion: await passkey() });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message ?? "Unexpected error: " + (data.error ?? res.status));
    if (location.pathname === "/console") {
      setView("loading");
      await afterSignIn();
    } else {
      location.assign("/console");
    }
  } catch (err) {
    signInMessage("signin-error", err.message);
  } finally {
    button.disabled = false;
  }
});

$("logout").addEventListener("click", async () => {
  $("logout").disabled = true;
  await postJson("/owner/logout", {}).catch(() => {});
  location.reload();
});
`;

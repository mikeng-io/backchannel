// Shared shell for the server-rendered hub pages (owner setup, bot approval, retire approval).
// Pages are React trees of stock shadcn/ui components rendered to a string in the Worker; the
// compiled stylesheet and every script are inlined under the per-request CSP nonce.

import { Moon, Sun } from "lucide-react";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { styles } from "./generated/styles.js";
import { Button } from "./ui/button.tsx";

// Inlined code is ours (repo constants, build outputs); this guards against a change that would
// end its <script> early or switch the HTML parser into script-data-escaped state.
function inlineSafe(code: string): string {
  if (/<\/script|<!--/i.test(code)) throw new Error("inline script contains </script or <!--");
  return code;
}

// Runs in <head>, before first paint, so a dark choice never flashes light. The stored choice
// ("light" or "dark") wins; without one the system preference decides and keeps being followed.
// The click handler is delegated so any page can render a ThemeToggle.
const THEME_SCRIPT = `
(function () {
  var root = document.documentElement;
  var media = matchMedia("(prefers-color-scheme: dark)");
  var stored = function () { try { return localStorage.getItem("theme"); } catch (e) { return null; } };
  var apply = function () { var t = stored(); root.classList.toggle("dark", t ? t === "dark" : media.matches); };
  apply();
  media.addEventListener("change", apply);
  document.addEventListener("click", function (event) {
    if (!event.target.closest("#theme-toggle")) return;
    var next = root.classList.contains("dark") ? "light" : "dark";
    try { localStorage.setItem("theme", next); } catch (e) {}
    apply();
  });
})();
`;

/** The light/dark switch; THEME_SCRIPT (in every page's head) handles the click. */
export function ThemeToggle() {
  return (
    <Button id="theme-toggle" type="button" variant="outline" size="icon" aria-label="Toggle theme">
      <Sun className="dark:hidden" aria-hidden="true" />
      <Moon className="hidden dark:block" aria-hidden="true" />
    </Button>
  );
}

/**
 * `flow` centres one focused card (setup, pairing, retire, errors). `app` renders the body as
 * is, for the owner console that lays out its own header and content.
 */
export type PageLayout = "flow" | "app";

export function htmlPage(
  nonce: string,
  title: string,
  body: ReactNode,
  scripts: readonly string[] = [],
  layout: PageLayout = "flow",
): string {
  const document = (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light dark" />
        <title>{title}</title>
        <script
          nonce={nonce}
          // biome-ignore lint/security/noDangerouslySetInnerHtml: constant script from this file
          dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }}
        />
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: build-time stylesheet, not user input */}
        <style nonce={nonce} dangerouslySetInnerHTML={{ __html: styles }} />
      </head>
      <body>
        {layout === "app" ? (
          body
        ) : (
          <div className="relative flex min-h-svh flex-col items-center justify-center px-4 pt-16 pb-10">
            <div className="absolute top-4 right-4">
              <ThemeToggle />
            </div>
            <main className="flex w-full max-w-lg flex-col gap-4">{body}</main>
          </div>
        )}
        {scripts.map((script) => (
          <script
            key={script}
            nonce={nonce}
            // biome-ignore lint/security/noDangerouslySetInnerHtml: page code from this repo, not user input
            dangerouslySetInnerHTML={{ __html: inlineSafe(script) }}
          />
        ))}
      </body>
    </html>
  );
  return `<!doctype html>${renderToString(document)}`;
}

// Radix renders these style attributes on the server: the hidden native inputs behind its radio
// and checkbox buttons (they carry the form values), the checkbox indicator, and the radio group.
// CSP drops a style attribute unless its hash is listed here; without them the hidden inputs
// would show. test/pages.test.ts fails when a page renders a style attribute not listed.
const STYLE_ATTRIBUTE_HASHES = [
  "'sha256-2cnE1GtP/E924RqY1dke4GjgMTwo242VoJSnZn4Jdcw='", // position:absolute;pointer-events:none;opacity:0;margin:0;transform:translateX(-100%)
  "'sha256-1OjyRYLAOH1vhXLUN4bBHal0rWxuwBDBP220NNc0CNU='", // pointer-events:none
  "'sha256-MtxTLcyxVEJFNLEIqbVTaqR4WWr0+lYSZ78AzGmNsuA='", // outline:none
];

export function contentSecurityPolicy(nonce: string): string {
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    `style-src 'nonce-${nonce}'`,
    `style-src-attr 'unsafe-hashes' ${STYLE_ATTRIBUTE_HASHES.join(" ")}`,
    // The stock theme's Geist font is inlined into the stylesheet as data: URIs.
    "font-src data:",
    "connect-src 'self'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join("; ");
}

export function htmlHeaders(headers: Headers, nonce: string): Headers {
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Content-Security-Policy", contentSecurityPolicy(nonce));
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("Cache-Control", "no-store");
  return headers;
}

import { describe, expect, it } from "vitest";
import { dashboardClient } from "../src/html/generated/dashboard-client.js";
import { styles } from "../src/html/generated/styles.js";
import { claimHub, fetchHub, openConsent, REDIRECT_URI, registerClient } from "./support/hub.ts";

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

/** Checks what the CSP requires of a page: everything inline is covered by the nonce or a hash. */
async function expectInlinedUnderCsp(res: Response, html: string, scripts: "some" | "theme-only") {
  const csp = res.headers.get("content-security-policy") ?? "";
  const nonce = /script-src 'nonce-([^']+)'/.exec(csp)?.[1];
  expect(nonce).toBeDefined();
  expect(csp).not.toContain("'unsafe-inline'");

  expect(html).toContain(`<style nonce="${nonce}">${styles}</style>`);
  expect(html.match(/<style\b[^>]*>/g)).toEqual([`<style nonce="${nonce}">`]);

  // Elements as the HTML parser splits them: a script runs until the first "</script".
  const elements = /<(script|style)\b([^>]*)>[\s\S]*?<\/\1>/gi;
  const scriptAttributes = [...html.matchAll(elements)]
    .filter(([, tag]) => tag === "script")
    .map(([, , attributes]) => attributes);
  // Every page carries the theme script in its head; "some" pages add their own after it.
  expect(scriptAttributes.length).toBeGreaterThan(scripts === "some" ? 1 : 0);
  if (scripts === "theme-only") expect(scriptAttributes.length).toBe(1);
  expect(html.indexOf("<script")).toBeLessThan(html.indexOf("<body"));
  for (const attributes of scriptAttributes) expect(attributes).toBe(` nonce="${nonce}"`);

  // The markup outside them: no other script, no event handlers, every style attribute hashed.
  const markup = html.replace(elements, "");
  expect(markup).not.toMatch(/<script/i);
  expect(markup).not.toMatch(/\son[a-z]+=/i);
  for (const [, value] of markup.matchAll(/\sstyle="([^"]*)"/g)) {
    expect(csp, `style="${value}"`).toContain(`'sha256-${await sha256(value ?? "")}'`);
  }
}

describe("hub pages", () => {
  it("inline the shadcn stylesheet and only nonce'd scripts on the setup page", async () => {
    const res = await fetchHub("/setup");
    expect(res.status).toBe(200);
    await expectInlinedUnderCsp(res, await res.text(), "some");
  });

  it("inline the stylesheet on the already-claimed page", async () => {
    await claimHub();
    const res = await fetchHub("/setup");
    expect(res.status).toBe(410);
    await expectInlinedUnderCsp(res, await res.text(), "theme-only");
  });

  it("inline the stylesheet, hydration bundle and page script on the consent page", async () => {
    await claimHub();
    const consent = await openConsent(await registerClient("Muse"));
    const res = new Response(null, { headers: consent.headers });
    await expectInlinedUnderCsp(res, consent.html, "some");
    // The bundle hydrates the server-rendered choices; the page script submits them.
    expect(consent.html).toContain('<div id="consent-choices" data-default-kind="client">');
    expect(consent.html).toContain("form.kind.value");
  });

  it("inline the stylesheet and the page script on the retire page", async () => {
    const res = await fetchHub("/retire");
    expect(res.status).toBe(200);
    const html = await res.text();
    await expectInlinedUnderCsp(res, html, "some");
    expect(html).toContain('get("code")');
  });

  it("inline the stylesheet and the page script on the bots page", async () => {
    const res = await fetchHub("/bots");
    expect(res.status).toBe(200);
    const html = await res.text();
    await expectInlinedUnderCsp(res, html, "some");
    expect(html).toContain("/owner/api/bots");
    expect(html).toContain("/owner/session");
  });

  it("inline the stylesheet and the page scripts on the threads page", async () => {
    const res = await fetchHub("/threads");
    expect(res.status).toBe(200);
    const html = await res.text();
    await expectInlinedUnderCsp(res, html, "some");
    expect(html).toContain("/owner/api/threads");
    expect(html).toContain('<template id="post-row">');
    expect(html).toContain("data-intent");
    expect(html).toContain('data-variant="destructive"');
    expect(html).toContain('href="/activity"');
  });

  it("inline the stylesheet and the page scripts on the activity page", async () => {
    const res = await fetchHub("/activity");
    expect(res.status).toBe(200);
    const html = await res.text();
    await expectInlinedUnderCsp(res, html, "some");
    expect(html).toContain("/owner/api/activity");
    expect(html).toContain('<template id="event-row">');
    expect(html).toContain('href="/threads"');
  });

  it("inline the stylesheet, chart bundle and page script on the dashboard page", async () => {
    const res = await fetchHub("/console");
    expect(res.status).toBe(200);
    const html = await res.text();
    await expectInlinedUnderCsp(res, html, "some");
    expect(html).toContain("/owner/api/overview");
    expect(html).toContain("bcCharts");
    expect(html).toContain('id="chart-posts"');
    for (const href of ["/console", "/threads", "/bots", "/activity"]) {
      expect(html).toContain(`href="${href}"`);
    }
  });

  it("redirects /owner to the dashboard", async () => {
    const res = await fetchHub("/owner", { redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("/console");
  });

  it("sets the theme before first paint and offers a switch on every page", async () => {
    for (const path of ["/setup", "/retire", "/console", "/threads", "/bots", "/activity"]) {
      const res = await fetchHub(path);
      const html = await res.text();
      expect(html.indexOf('classList.toggle("dark"'), path).toBeGreaterThan(-1);
      expect(html.indexOf('classList.toggle("dark"'), path).toBeLessThan(html.indexOf("<body"));
      expect(html, path).toContain('id="theme-toggle"');
    }
  });

  it("never write bot-supplied text into the owner pages as HTML", async () => {
    for (const path of ["/console", "/bots", "/threads", "/activity"]) {
      // The chart bundle is React and Recharts, which use innerHTML internally; it never sees
      // bot text (the page script passes numbers and event names to it).
      const html = (await (await fetchHub(path)).text()).replace(dashboardClient, "");
      expect(html, path).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
    }
  });

  it("inline the stylesheet on the pairing error page", async () => {
    const query = new URLSearchParams({
      response_type: "code",
      client_id: await registerClient("Muse"),
      redirect_uri: REDIRECT_URI,
      code_challenge: "x".repeat(43),
      code_challenge_method: "S256",
    });
    const res = await fetchHub(`/authorize?${query}`);
    expect(res.status).toBe(409);
    const html = await res.text();
    await expectInlinedUnderCsp(res, html, "theme-only");
    expect(html).toContain("This Backchannel has no owner yet.");
  });
});

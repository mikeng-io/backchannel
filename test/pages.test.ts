import { describe, expect, it } from "vitest";
import { styles } from "../src/html/generated/styles.js";
import { claimHub, fetchHub, openConsent, REDIRECT_URI, registerClient } from "./support/hub.ts";

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

/** Checks what the CSP requires of a page: everything inline is covered by the nonce or a hash. */
async function expectInlinedUnderCsp(res: Response, html: string, scripts: "some" | "none") {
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
  expect(scriptAttributes.length > 0).toBe(scripts === "some");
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
    await expectInlinedUnderCsp(res, await res.text(), "none");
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

  it("never write bot-supplied text into the owner pages as HTML", async () => {
    for (const path of ["/bots", "/threads", "/activity"]) {
      const html = await (await fetchHub(path)).text();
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
    await expectInlinedUnderCsp(res, html, "none");
    expect(html).toContain("This Backchannel has no owner yet.");
  });
});

// The fake internet the Worker sees in tests (vitest.config.ts → outboundService). Runs in Node.
import { createHmac } from "node:crypto";
import { STRIPE_TEST_SECRET } from "./constants.ts";

type Handler = (request: Request) => Response | Promise<Response>;

const status = (code: number) => new Response(null, { status: code });

const routes: Record<string, Handler> = {
  // The release check always sees v9.9.9 as the latest release.
  "https://github.com/mikeng-io/backchannel/releases/latest": () =>
    new Response(null, {
      status: 302,
      headers: { location: "https://github.com/mikeng-io/backchannel/releases/tag/v9.9.9" },
    }),

  // Standard Webhooks receiver: accepts only signed JSON posts.
  "https://hooks.test/ok": (request) => {
    const signed =
      request.method === "POST" &&
      request.headers.get("content-type") === "application/json" &&
      request.headers.get("webhook-id")?.startsWith("msg_") &&
      /^\d+$/.test(request.headers.get("webhook-timestamp") ?? "") &&
      request.headers.get("webhook-signature")?.startsWith("v1,");
    return status(signed ? 204 : 400);
  },

  "https://hooks.test/fail": () => status(500),

  // A receiver that takes a moment, so a test can post while a delivery is in flight.
  "https://hooks.test/slow": async () => {
    await new Promise((r) => setTimeout(r, 400));
    return status(204);
  },

  // A client metadata document behind bot protection, like chatgpt.com's for Codex.
  "https://blocked.test/client.json": () =>
    new Response("<html>blocked</html>", { status: 403, headers: { "content-type": "text/html" } }),

  // Stripe-style receiver: recomputes the HMAC in Grok-Signature with STRIPE_TEST_SECRET.
  "https://hooks.test/stripe": async (request) => {
    const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(request.headers.get("grok-signature") ?? "");
    if (!match) return status(401);
    const expected = createHmac("sha256", STRIPE_TEST_SECRET)
      .update(`${match[1]}.${await request.text()}`)
      .digest("hex");
    return status(expected === match[2] ? 204 : 401);
  },
};

export const outbound: Handler = (request) =>
  routes[request.url]?.(request) ??
  new Response(`unexpected outbound request: ${request.url}`, { status: 502 });

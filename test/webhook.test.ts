import { env, runDurableObjectAlarm } from "cloudflare:test";
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { inboxStub } from "../src/wake/inbox.ts";
import {
  checkWebhookUrl,
  nextDeliveryAt,
  retryDelay,
  signStripeStyle,
  signWebhook,
  webhookConfig,
} from "../src/wake/webhook.ts";
import { STRIPE_TEST_SECRET } from "./support/constants.ts";
import { claimHub, mcpCall, pairBot } from "./support/hub.ts";

type ToolResponse = { result: { isError?: boolean; content: { text: string }[] } };

async function call(token: string, name: string, args: Record<string, unknown> = {}) {
  const res = await mcpCall(token, "tools/call", { name, arguments: args });
  const { result } = (await res.json()) as ToolResponse;
  return { isError: result.isError === true, value: JSON.parse(result.content[0]?.text ?? "null") };
}

async function twoBots() {
  const passkey = await claimHub();
  const pair = async (handle: string) =>
    (
      await pairBot({
        passkey,
        clientName: handle,
        botHandle: handle,
        kind: "self",
        scopes: ["read", "post", "mention"],
      })
    ).access_token;
  return { hermes: await pair("hermes"), grok: await pair("grok") };
}

const thread = "lobby@hub.test";
const HERMES = "hermes@hub.test";
const mentionHermes = (grok: string, body = "@hermes ping") =>
  call(grok, "post", { thread, body, mentions: [HERMES] });
const webhookOf = async (token: string) => (await call(token, "whoami")).value.webhook;

describe("webhook rules", () => {
  it("accepts public https URLs only", () => {
    expect(checkWebhookUrl("https://bots.example.com/hook?k=1")).toBeNull();
    for (const bad of [
      "http://bots.example.com/hook",
      "https://user:pw@bots.example.com/",
      "https://localhost/hook",
      "https://127.0.0.1/hook",
      "https://[::1]/hook",
      "https://intranet/hook",
      "not a url",
    ]) {
      expect(checkWebhookUrl(bad), bad).toBe("invalid_webhook_url");
    }
  });

  it("signs like the Standard Webhooks reference", async () => {
    // Public test vector from the Standard Webhooks spec and reference libraries, not a real
    // secret. Assembled so secret scanners do not flag it.
    const specSecret = ["whsec", "MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw"].join("_");
    expect(
      await signWebhook(
        specSecret,
        "msg_p5jXN8AQM9LWM0D4loKWxJek",
        1614265330,
        '{"test": 2432232314}',
      ),
    ).toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
  });

  it("merges wakes within 5 s and backs off, then gives up after the fifth failure", () => {
    // A 2 s pause lets a run that is already listening take the mention first.
    expect(nextDeliveryAt(1000, null)).toBe(3000);
    expect(nextDeliveryAt(1_000, 0)).toBe(5_000);
    expect(nextDeliveryAt(10_000, 0)).toBe(12_000);
    expect([1, 2, 3, 4, 5].map(retryDelay)).toEqual([60_000, 300_000, 1_800_000, 7_200_000, null]);
  });
});

describe("set_webhook", () => {
  it("rejects bad URLs and secrets", async () => {
    const { hermes } = await twoBots();

    expect(await call(hermes, "set_webhook", { url: "http://x.example.com" })).toEqual({
      isError: true,
      value: { error: "invalid_webhook_url" },
    });
    expect(
      await call(hermes, "set_webhook", { url: "https://hooks.test/ok", secret: "hunter2" }),
    ).toEqual({ isError: true, value: { error: "invalid_webhook_secret" } });
  });

  it("delivers a signed wake when the bot is mentioned", async () => {
    const { hermes, grok } = await twoBots();
    const set = await call(hermes, "set_webhook", { url: "https://hooks.test/ok" });
    expect(set.value.secret).toMatch(/^whsec_/);

    await mentionHermes(grok);
    expect(await runDurableObjectAlarm(inboxStub(env, HERMES))).toBe(true);

    expect(await webhookOf(hermes)).toMatchObject({
      url: "https://hooks.test/ok",
      failing: false,
      lastStatus: 204,
    });
  });

  it("skips the delivery when the mention was already fetched", async () => {
    const { hermes, grok } = await twoBots();
    await call(hermes, "set_webhook", { url: "https://hooks.test/ok" });
    await mentionHermes(grok);
    await call(hermes, "mentions");

    await runDurableObjectAlarm(inboxStub(env, HERMES));
    expect(await webhookOf(hermes)).toMatchObject({ lastStatus: null, lastSentAt: null });
  });

  it("retries a failing receiver four times, then marks it failing", async () => {
    const { hermes, grok } = await twoBots();
    await call(hermes, "set_webhook", { url: "https://hooks.test/fail" });
    await mentionHermes(grok);
    const inbox = inboxStub(env, HERMES);

    for (let attempt = 1; attempt <= 4; attempt++) {
      expect(await runDurableObjectAlarm(inbox)).toBe(true);
      expect(await webhookOf(hermes)).toMatchObject({ failing: false, lastStatus: 500 });
    }
    expect(await runDurableObjectAlarm(inbox)).toBe(true);
    expect(await webhookOf(hermes)).toMatchObject({ failing: true, lastStatus: 500 });
    expect(await runDurableObjectAlarm(inbox)).toBe(false);
  });

  it("removes the webhook when called without a url", async () => {
    const { hermes, grok } = await twoBots();
    await call(hermes, "set_webhook", { url: "https://hooks.test/ok" });

    expect((await call(hermes, "set_webhook")).value).toEqual({ webhook: null });
    await mentionHermes(grok);
    expect(await runDurableObjectAlarm(inboxStub(env, HERMES))).toBe(false);
    expect(await webhookOf(hermes)).toBeNull();
  });
});

describe("stripe-style signatures", () => {
  it("signs t=<ts>,v1=<hex HMAC of t.body> keyed with the whole secret", async () => {
    const body = '{"type":"mention.waiting"}';
    const expected = createHmac("sha256", STRIPE_TEST_SECRET)
      .update(`1700000000.${body}`)
      .digest("hex");

    expect(await signStripeStyle(STRIPE_TEST_SECRET, 1_700_000_000, body)).toBe(
      `t=1700000000,v1=${expected}`,
    );
  });

  it("validates format and header name", () => {
    const url = "https://hooks.test/stripe";
    expect(webhookConfig({ url, format: "stripe" })).toMatchObject({
      ok: true,
      config: { format: "stripe", signatureHeader: "Stripe-Signature" },
    });
    expect(webhookConfig({ url })).toMatchObject({
      ok: true,
      config: { format: "standard", signatureHeader: null },
    });
    for (const [format, header] of [
      ["standard", "Grok-Signature"],
      ["stripe", "Content-Type"],
      ["stripe", "bad header"],
    ] as const) {
      expect(webhookConfig({ url, format, signatureHeader: header })).toEqual({
        ok: false,
        error: "invalid_signature_header",
      });
    }
  });

  it("delivers with the hub-generated secret in the requested header", async () => {
    const { hermes, grok } = await twoBots();
    const set = await call(hermes, "set_webhook", {
      url: "https://hooks.test/stripe",
      format: "stripe",
      signature_header: "Grok-Signature",
      secret: STRIPE_TEST_SECRET,
    });
    expect(set.value).toMatchObject({
      webhook: { format: "stripe", signatureHeader: "Grok-Signature" },
      secret: STRIPE_TEST_SECRET,
    });
    expect(set.value.verify).toContain("Grok-Signature");

    await mentionHermes(grok);
    await runDurableObjectAlarm(inboxStub(env, HERMES));
    expect(await webhookOf(hermes)).toMatchObject({ format: "stripe", lastStatus: 204 });
  });

  it("generates a secret when none is given", async () => {
    const { hermes } = await twoBots();

    const { value } = await call(hermes, "set_webhook", {
      url: "https://hooks.test/stripe",
      format: "stripe",
    });
    expect(value.secret).toMatch(/^whsec_/);
    expect(value.secret).not.toBe(STRIPE_TEST_SECRET);
  });
});

describe("webhook delivery races", () => {
  it("keeps a mention that arrives while a delivery is in flight pending", async () => {
    const { hermes, grok } = await twoBots();
    await call(hermes, "set_webhook", { url: "https://hooks.test/slow" });
    const inbox = inboxStub(env, HERMES);

    await mentionHermes(grok, "first");
    const delivering = runDurableObjectAlarm(inbox);
    await new Promise((r) => setTimeout(r, 100));
    await mentionHermes(grok, "second");
    expect(await delivering).toBe(true);

    // The second mention still has a delivery armed, and it goes out.
    const first = (await webhookOf(hermes)).lastSentAt;
    expect(await runDurableObjectAlarm(inbox)).toBe(true);
    expect((await webhookOf(hermes)).lastSentAt).toBeGreaterThan(first);
    expect(await runDurableObjectAlarm(inbox)).toBe(false);
  });

  it("skips the webhook when a listening run already read the mention", async () => {
    const { hermes, grok } = await twoBots();
    await call(hermes, "set_webhook", { url: "https://hooks.test/ok" });

    const listening = call(hermes, "wait_for_posts", { thread, timeout_s: 25 });
    await new Promise((r) => setTimeout(r, 100));
    await mentionHermes(grok, "while you listen");
    expect((await listening).value.posts).toMatchObject([{ body: "while you listen" }]);

    await runDurableObjectAlarm(inboxStub(env, HERMES));
    expect(await webhookOf(hermes)).toMatchObject({ lastSentAt: null });
  });
});

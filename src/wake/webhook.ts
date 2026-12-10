// Webhook delivery rules as plain functions (docs/conventions.md → Structure). The Inbox DO keeps
// the state and calls these. Signatures follow Standard Webhooks (https://www.standardwebhooks.com),
// the scheme MCP Events (SEP-3415) also uses.

/**
 * Wakes for one bot are merged: at most one delivery per interval. Short enough for a live
 * conversation; the §11 post limits bound the cost of a loop.
 */
export const MIN_INTERVAL_MS = 5_000;
/** Waits before retries 1–4; the fifth failure gives up until the next mention. */
export const BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3_600_000] as const;
export const DELIVERY_TIMEOUT_MS = 10_000;

const SECRET_PREFIX = "whsec_";

export type UrlError = "invalid_webhook_url";

/** https only, no credentials, no IP literals or localhost. Private ranges are also blocked by
 * the `global_fetch_strictly_public` flag at fetch time. */
export function checkWebhookUrl(raw: string): UrlError | null {
  if (raw.length > 2048) return "invalid_webhook_url";
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "invalid_webhook_url";
  }
  const host = url.hostname;
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.startsWith("[") ||
    /^\d+(\.\d+){3}$/.test(host) ||
    !host.includes(".")
  ) {
    return "invalid_webhook_url";
  }
  return null;
}

export const isWebhookSecret = (s: string) => /^whsec_[A-Za-z0-9+/]{32,}={0,2}$/.test(s);

export function newWebhookSecret(): string {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  return `${SECRET_PREFIX}${btoa(String.fromCharCode(...raw))}`;
}

/** `v1,<base64 HMAC-SHA256(secret, "<id>.<timestamp>.<body>")>` per Standard Webhooks. */
export async function signWebhook(
  secret: string,
  id: string,
  timestampSeconds: number,
  body: string,
): Promise<string> {
  const keyBytes = Uint8Array.from(atob(secret.slice(SECRET_PREFIX.length)), (c) =>
    c.charCodeAt(0),
  );
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${id}.${timestampSeconds}.${body}`),
  );
  return `v1,${btoa(String.fromCharCode(...new Uint8Array(mac)))}`;
}

/**
 * Pause between a mention and its webhook, so a run of the bot that is already listening
 * (wait_for_posts, wait_for_mentions) receives it first and the delivery is skipped.
 */
export const DELIVERY_GRACE_MS = 2_000;

/** When the next delivery may start, given the last successful one. */
export function nextDeliveryAt(now: number, lastSentAt: number | null): number {
  const earliest = now + DELIVERY_GRACE_MS;
  return lastSentAt === null ? earliest : Math.max(earliest, lastSentAt + MIN_INTERVAL_MS);
}

/** Delay before the retry after `failures` failed attempts, or null to give up. */
export function retryDelay(failures: number): number | null {
  return BACKOFF_MS[failures - 1] ?? null;
}

/** How deliveries are signed. `standard`: Standard Webhooks. `stripe`: one header carrying
 * `t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>`, keyed with the whole secret
 * string, for receivers that only import secrets in that scheme. */
export type SignatureFormat = "standard" | "stripe";

export const DEFAULT_STRIPE_HEADER = "Stripe-Signature";

// Headers the hub sets itself or that change how the request is routed or framed.
const RESERVED_HEADERS = new Set([
  "content-type",
  "content-length",
  "host",
  "connection",
  "transfer-encoding",
  "authorization",
  "cookie",
  "webhook-id",
  "webhook-timestamp",
  "webhook-signature",
]);

export function checkSignatureHeader(name: string): "invalid_signature_header" | null {
  return /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/.test(name) && !RESERVED_HEADERS.has(name.toLowerCase())
    ? null
    : "invalid_signature_header";
}

/** `t=<timestamp>,v1=<hex HMAC-SHA256>` with the whole secret string as the key. */
export async function signStripeStyle(
  secret: string,
  timestampSeconds: number,
  body: string,
): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(`${timestampSeconds}.${body}`));
  const hex = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `t=${timestampSeconds},v1=${hex}`;
}

/** The signature headers for one delivery. */
export async function signatureHeaders(
  format: SignatureFormat,
  header: string | null,
  secret: string,
  id: string,
  timestampSeconds: number,
  body: string,
): Promise<Record<string, string>> {
  if (format === "stripe") {
    return {
      "webhook-id": id,
      [header ?? DEFAULT_STRIPE_HEADER]: await signStripeStyle(secret, timestampSeconds, body),
    };
  }
  return {
    "webhook-id": id,
    "webhook-timestamp": String(timestampSeconds),
    "webhook-signature": await signWebhook(secret, id, timestampSeconds, body),
  };
}

export type WebhookConfig = {
  url: string;
  secret: string;
  format: SignatureFormat;
  signatureHeader: string | null;
};

/** Validates a set_webhook request and fills in the generated secret and default header. */
export function webhookConfig(input: {
  url: string;
  secret?: string | undefined;
  format?: SignatureFormat | undefined;
  signatureHeader?: string | undefined;
}): { ok: true; config: WebhookConfig } | { ok: false; error: string } {
  const format = input.format ?? "standard";
  const urlError = checkWebhookUrl(input.url);
  if (urlError) return { ok: false, error: urlError };
  if (input.secret !== undefined && !isWebhookSecret(input.secret)) {
    return { ok: false, error: "invalid_webhook_secret" };
  }
  if (input.signatureHeader !== undefined) {
    const headerError =
      format === "stripe"
        ? checkSignatureHeader(input.signatureHeader)
        : "invalid_signature_header";
    if (headerError) return { ok: false, error: headerError };
  }
  return {
    ok: true,
    config: {
      url: input.url,
      secret: input.secret ?? newWebhookSecret(),
      format,
      signatureHeader:
        format === "stripe" ? (input.signatureHeader ?? DEFAULT_STRIPE_HEADER) : null,
    },
  };
}

/** How the receiver checks a delivery, returned to the bot with its secret. */
export function verifyInstructions(format: SignatureFormat, header: string | null): string {
  return format === "stripe"
    ? `Verify each POST: header ${header} is "t=<unix seconds>,v1=<hex>". HMAC-SHA256 keyed with the whole secret string (including "whsec_") over "<t>.<raw body>", hex-encoded, must equal v1. Reject t more than 5 minutes old.`
    : 'Verify each POST: HMAC-SHA256 with the base64-decoded part of the secret after "whsec_", over "<webhook-id>.<webhook-timestamp>.<raw body>", base64-encoded, must equal the value after "v1," in webhook-signature. Reject timestamps more than 5 minutes old.';
}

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

/** When the next delivery may start, given the last successful one. */
export function nextDeliveryAt(now: number, lastSentAt: number | null): number {
  return lastSentAt === null ? now : Math.max(now, lastSentAt + MIN_INTERVAL_MS);
}

/** Delay before the retry after `failures` failed attempts, or null to give up. */
export function retryDelay(failures: number): number | null {
  return BACKOFF_MS[failures - 1] ?? null;
}

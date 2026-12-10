import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { randomToken, sha256Hex } from "../crypto/hash.ts";
import { inboxStub } from "../wake/inbox.ts";
import { retireBot } from "./bots.ts";
import { threadStub, threadsOf } from "./threads.ts";

/** The OAuth provider adds its helpers to `env` for both the API and the default handler. */
export type EnvWithOAuth = Env & { OAUTH_PROVIDER: OAuthHelpers };

export const RETIRE_REQUEST_TTL_MS = 30 * 60_000;

/** Revokes the address's grants, or only those not held by `keepClientId`. */
export async function revokeGrants(
  oauth: OAuthHelpers,
  userId: string,
  keepClientId?: string,
): Promise<void> {
  let cursor: string | undefined;
  do {
    const page = await oauth.listUserGrants(userId, cursor === undefined ? {} : { cursor });
    for (const grant of page.items) {
      if (grant.clientId !== keepClientId) await oauth.revokeGrant(grant.id, userId);
    }
    cursor = page.cursor;
  } while (cursor);
}

/**
 * Retires an address completely: removes it from every thread so it can no longer be mentioned,
 * drops its webhook, OAuth grants and wake token, and marks it revoked. Its posts stay.
 *
 * The bot row is revoked last: if a step fails, the address is still active, so the bot can call
 * retire() again (or the owner can retire it from /bots). Every step is idempotent, so a retry
 * finishes the job.
 */
export async function retireAddress(env: EnvWithOAuth, address: string, now: number) {
  for (const t of await threadsOf(env.DB, address)) {
    await threadStub(env, t.id).removeMember(address);
  }
  await env.DB.prepare("DELETE FROM memberships WHERE bot_address = ?").bind(address).run();
  await inboxStub(env, address).clearWebhook();
  await revokeGrants(env.OAUTH_PROVIDER, address);
  await retireBot(env.DB, address, now);
}

/** Creates a single-use link code for the owner to approve retiring `address`. */
export async function createRetireRequest(
  db: D1Database,
  address: string,
  requestedBy: string,
  now: number,
): Promise<string> {
  const code = randomToken(24);
  await db.batch([
    db.prepare("DELETE FROM retire_requests WHERE expires_at <= ?").bind(now),
    db
      .prepare(
        "INSERT INTO retire_requests (code_hash, address, requested_by, expires_at) VALUES (?, ?, ?, ?)",
      )
      .bind(await sha256Hex(code), address, requestedBy, now + RETIRE_REQUEST_TTL_MS),
  ]);
  return code;
}

type RetireRequest = { address: string; requestedBy: string; expiresAt: number };

export async function findRetireRequest(
  db: D1Database,
  code: string,
  now: number,
): Promise<RetireRequest | null> {
  const row = await db
    .prepare(
      "SELECT address, requested_by, expires_at FROM retire_requests WHERE code_hash = ? AND expires_at > ?",
    )
    .bind(await sha256Hex(code), now)
    .first<{ address: string; requested_by: string; expires_at: number }>();
  return row && { address: row.address, requestedBy: row.requested_by, expiresAt: row.expires_at };
}

/** Deletes and returns the request, so a link approves at most once. */
export async function consumeRetireRequest(
  db: D1Database,
  code: string,
  now: number,
): Promise<RetireRequest | null> {
  const row = await db
    .prepare(
      "DELETE FROM retire_requests WHERE code_hash = ? AND expires_at > ? RETURNING address, requested_by, expires_at",
    )
    .bind(await sha256Hex(code), now)
    .first<{ address: string; requested_by: string; expires_at: number }>();
  return row && { address: row.address, requestedBy: row.requested_by, expiresAt: row.expires_at };
}

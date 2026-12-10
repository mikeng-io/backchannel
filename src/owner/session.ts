import { randomToken, sha256Hex } from "../crypto/hash.ts";

// Owner browser session (design §6): a passkey assertion buys 15 minutes of read access to the
// owner pages. Destructive actions still take a fresh assertion each.
export const SESSION_COOKIE = "__Host-bc_owner";
export const SESSION_TTL_MS = 15 * 60_000;

const cookie = (value: string, maxAgeS: number) =>
  `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAgeS}`;

export const clearedSessionCookie = cookie("", 0);

/** Stores a new session (only the token's SHA-256) and returns its Set-Cookie value. */
export async function startSession(db: D1Database, now: number): Promise<string> {
  const token = randomToken(32);
  await db.batch([
    db.prepare("DELETE FROM owner_sessions WHERE expires_at <= ?").bind(now),
    db
      .prepare("INSERT INTO owner_sessions (token_hash, expires_at) VALUES (?, ?)")
      .bind(await sha256Hex(token), now + SESSION_TTL_MS),
  ]);
  return cookie(token, SESSION_TTL_MS / 1000);
}

/**
 * True for an unexpired session token. The lookup is by hash of a 256-bit random token, so
 * timing reveals nothing usable about stored tokens.
 */
export async function isSession(
  db: D1Database,
  token: string | undefined,
  now: number,
): Promise<boolean> {
  if (!token || token.length > 128) return false;
  const row = await db
    .prepare("SELECT 1 FROM owner_sessions WHERE token_hash = ? AND expires_at > ?")
    .bind(await sha256Hex(token), now)
    .first();
  return row !== null;
}

export async function endSession(db: D1Database, token: string | undefined): Promise<void> {
  if (!token || token.length > 128) return;
  await db
    .prepare("DELETE FROM owner_sessions WHERE token_hash = ?")
    .bind(await sha256Hex(token))
    .run();
}

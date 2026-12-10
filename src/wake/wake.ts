import { randomToken, sha256Hex } from "../crypto/hash.ts";
import { threadStub, threadsOf } from "../registry/threads.ts";
import { inboxStub } from "./inbox.ts";

/** Unseen mentions of `bot` across its threads. */
export async function unseenMentions(env: Env, bot: string, at: number): Promise<number> {
  const counts = await Promise.all(
    (await threadsOf(env.DB, bot)).map((t) => threadStub(env, t.id).unseenCount(bot, at)),
  );
  return counts.reduce((a, b) => a + b, 0);
}

/**
 * Returns at once if `bot` has unseen mentions, otherwise waits up to `timeoutMs` for one. The
 * inbox version is read before counting, so a mention that lands between the count and the wait
 * still wakes it. A wake carries a count only, never post content.
 */
export async function waitForWake(
  env: Env,
  bot: string,
  timeoutMs: number,
): Promise<{ unseen: number }> {
  const inbox = inboxStub(env, bot);
  const since = await inbox.version();
  const unseen = await unseenMentions(env, bot, Date.now());
  if (unseen > 0 || !(await inbox.wait(since, timeoutMs))) return { unseen };
  return { unseen: await unseenMentions(env, bot, Date.now()) };
}

const TOKEN_PREFIX = "bcw_";

/**
 * Issues a new wake token for `bot`, replacing any earlier one. Only its hash is stored. A wake
 * token can only ask "is anything waiting?", so hooks and scripts can hold it without holding the
 * bot's MCP credentials.
 */
export async function issueWakeToken(db: D1Database, bot: string, at: number): Promise<string> {
  const token = `${TOKEN_PREFIX}${randomToken(32)}`;
  await db
    .prepare(
      `INSERT INTO wake_tokens (bot, token_hash, created_at) VALUES (?, ?, ?)
       ON CONFLICT (bot) DO UPDATE SET token_hash = excluded.token_hash, created_at = excluded.created_at`,
    )
    .bind(bot, await sha256Hex(token), at)
    .run();
  return token;
}

/** The active bot a wake token belongs to, or null. */
export async function botForWakeToken(db: D1Database, token: string): Promise<string | null> {
  if (!token.startsWith(TOKEN_PREFIX)) return null;
  const row = await db
    .prepare(
      `SELECT w.bot FROM wake_tokens w JOIN bots b ON b.address = w.bot
       WHERE w.token_hash = ? AND b.status = 'active'`,
    )
    .bind(await sha256Hex(token))
    .first<{ bot: string }>();
  return row?.bot ?? null;
}

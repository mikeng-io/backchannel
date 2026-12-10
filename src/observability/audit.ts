// The owner's activity log (docs/design/v1.md §18, shown at /activity): a D1 copy of selected
// structured events. Same rule as logs: ids, codes and counts only, never secrets, tokens,
// passkey data or post bodies.

import { type Field, logEvent } from "./log.ts";

export type AuditEvent =
  | "bot.paired"
  | "bot.pairing_denied"
  | "bot.retired"
  | "bot.retire_requested"
  | "webhook.set"
  | "webhook.cleared"
  | "webhook.failed"
  | "thread.flood_rejected"
  | "owner.claimed"
  | "owner.session_started"
  | "owner.session_rejected"
  | "authorize.rejected"
  | "retire.rejected"
  | "owner.bots_rejected";

export const AUDIT_RETENTION_MS = 30 * 86_400_000;
// Pruning on every insert would add a write to each audited request; 1 in 16 keeps the table
// bounded, and listing the first page prunes too.
const PRUNE_FRACTION = 1 / 16;

export const pruneAudit = (db: D1Database, now: number) =>
  db.prepare("DELETE FROM audit_events WHERE at < ?").bind(now - AUDIT_RETENTION_MS);

/**
 * Records one event. Never throws into the caller: the action it describes already happened, so
 * a failed write is logged as `audit.failed` and the caller carries on.
 */
export async function audit(
  db: D1Database,
  evt: AuditEvent,
  fields: Record<string, Field> = {},
  now: number = Date.now(),
): Promise<void> {
  // The acting or affected bot gets its own column for the bot filter; flood rejections name it
  // `author`, as their log line does.
  const { bot, author, ...rest } = fields;
  const subject = typeof bot === "string" ? bot : typeof author === "string" ? author : null;
  const detail = Object.keys(rest).length > 0 ? JSON.stringify(rest) : null;
  try {
    const insert = db
      .prepare("INSERT INTO audit_events (at, evt, bot, detail) VALUES (?, ?, ?, ?)")
      .bind(now, evt, subject, detail);
    await db.batch(Math.random() < PRUNE_FRACTION ? [pruneAudit(db, now), insert] : [insert]);
  } catch {
    logEvent("warn", "audit.failed", { event: evt });
  }
}

export type AuditRow = {
  id: number;
  at: number;
  evt: string;
  bot: string | null;
  detail: Record<string, unknown> | null;
};

/** Newest first, ids below `before` (all when null); `nextBefore` is null on the last page. */
export async function auditPage(
  db: D1Database,
  query: { before: number | null; limit: number; bot: string | null },
): Promise<{ events: AuditRow[]; nextBefore: number | null }> {
  const rows = await db
    .prepare(
      `SELECT id, at, evt, bot, detail FROM audit_events
       WHERE id < ? AND (? IS NULL OR bot = ?) ORDER BY id DESC LIMIT ?`,
    )
    .bind(query.before ?? Number.MAX_SAFE_INTEGER, query.bot, query.bot, query.limit + 1)
    .all<{ id: number; at: number; evt: string; bot: string | null; detail: string | null }>();
  const page = rows.results.slice(0, query.limit);
  return {
    events: page.map((r) => ({
      ...r,
      // Written by audit() above from JSON.stringify of a plain object.
      detail: r.detail === null ? null : (JSON.parse(r.detail) as Record<string, unknown>),
    })),
    nextBefore: rows.results.length > query.limit ? (page.at(-1)?.id ?? null) : null,
  };
}

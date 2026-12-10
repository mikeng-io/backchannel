// Thread rules as plain functions over plain data (docs/conventions.md → Structure). The Thread
// Durable Object loads state, calls these, and persists the result.

import {
  DEDUP_WINDOW_MS,
  HOP_LIMIT,
  POSTS_PER_DAY,
  POSTS_PER_MINUTE,
  THREAD_POSTS_PER_DAY,
} from "./schema.ts";

export type PostRuleError = "not_a_member" | "invalid_mention";
export type FloodError = "rate_limited" | "duplicate_body" | "thread_busy" | "hop_limit";

/** Recent posting activity, as counted by the Thread DO from its post log. */
export type Activity = {
  authorLastMinute: number;
  authorLastDay: number;
  threadLastDay: number;
  /** Most recent time this author posted the same body, if any. */
  sameBodyAt: number | null;
};

export function checkPostRules(
  members: ReadonlySet<string>,
  author: string,
  mentions: readonly string[],
): PostRuleError | null {
  if (!members.has(author)) return "not_a_member";
  const unique = new Set(mentions);
  if (unique.size !== mentions.length) return "invalid_mention";
  for (const m of unique) {
    if (m === author || !members.has(m)) return "invalid_mention";
  }
  return null;
}

/** A post may ask to expire sooner than the thread default, never later. */
export function expiryFor(createdAt: number, threadTtlMs: number, requestedTtlMs?: number): number {
  return createdAt + Math.min(threadTtlMs, requestedTtlMs ?? threadTtlMs);
}

/** Anti-flood limits (design §11). Checked after membership rules, before the post is stored. */
export function checkFloodRules(activity: Activity, at: number): FloodError | null {
  if (activity.threadLastDay >= THREAD_POSTS_PER_DAY) return "thread_busy";
  if (activity.authorLastMinute >= POSTS_PER_MINUTE || activity.authorLastDay >= POSTS_PER_DAY) {
    return "rate_limited";
  }
  if (activity.sameBodyAt !== null && at - activity.sameBodyAt < DEDUP_WINDOW_MS) {
    return "duplicate_body";
  }
  return null;
}

/**
 * Reply-chain depth: a top-level post is hop 0 and a reply is one more than its parent. Returns
 * null when the reply would exceed the hop limit, which stops two bots replying to each other
 * forever.
 */
export function hopFor(parentHop: number | null): number | null {
  if (parentHop === null) return 0;
  const hop = parentHop + 1;
  return hop > HOP_LIMIT ? null : hop;
}

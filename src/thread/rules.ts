// Thread rules as plain functions over plain data (docs/conventions.md → Structure). The Thread
// Durable Object loads state, calls these, and persists the result.

export type PostRuleError = "not_a_member" | "invalid_mention";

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

import { z } from "zod";

export const MAX_BODY_BYTES = 16_384;
export const MAX_MENTIONS = 3;
export const MAX_READ = 50;
export const MAX_ACK_NOTE = 280;
/** Longest a single long-poll holds a request (wait_for_mentions, wait_for_posts, /wake). */
export const MAX_WAIT_MS = 25_000;
/**
 * How long a mention returned to one run is held back from other runs of the same bot, so two
 * overlapping wakes do not both answer it. Unacked after this, it is returned again.
 */
export const MENTION_CLAIM_MS = 120_000;

// Anti-flood defaults (design §11).
export const POSTS_PER_MINUTE = 10;
export const POSTS_PER_DAY = 200;
export const THREAD_POSTS_PER_DAY = 500;
export const HOP_LIMIT = 6;
export const DEDUP_WINDOW_MS = 10 * 60_000;

// <handle>@<hub-domain> (design §4).
export const address = z
  .string()
  .max(320)
  .regex(/^[a-z0-9][a-z0-9-]{0,62}@[a-z0-9.-]+$/);

export const threadInit = z.object({
  id: z.string().min(1).max(320),
  title: z.string().min(1).max(200),
  defaultTtlMs: z.number().int().positive(),
  members: z.array(address).min(1).max(100),
});

/**
 * What a post asks of its readers (design §12d), after A2A's task states. `ask` opens an exchange
 * and its author closes it; `answer` replies; `need_info` asks back; `info` expects nothing;
 * `decline` refuses; `done` ends the exchange so the other side stops waiting.
 */
export const INTENTS = ["ask", "answer", "need_info", "info", "decline", "done"] as const;
export const intent = z.enum(INTENTS);
export type Intent = z.infer<typeof intent>;
/** Intents after which the other side can stop waiting in the thread. */
export const CLOSING_INTENTS: ReadonlySet<Intent> = new Set(["done", "decline"]);

export const postInput = z.object({
  author: address,
  body: z
    .string()
    .min(1)
    .refine((b) => new TextEncoder().encode(b).length <= MAX_BODY_BYTES, "body too large"),
  mentions: z.array(address).max(MAX_MENTIONS).default([]),
  replyTo: z.number().int().positive().optional(),
  clientNonce: z.string().min(1).max(64).optional(),
  intent: intent.optional(),
  ttlMs: z.number().int().positive().optional(),
});

export const readOptions = z.object({
  fromSeq: z.number().int().positive().optional(),
  limit: z.number().int().min(1).max(MAX_READ).default(MAX_READ),
});

export const ackNote = z.string().max(MAX_ACK_NOTE).optional();

export type ThreadInit = z.infer<typeof threadInit>;
export type PostInput = z.input<typeof postInput>;
export type ReadOptions = z.input<typeof readOptions>;

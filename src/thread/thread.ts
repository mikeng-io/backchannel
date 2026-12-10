import { DurableObject } from "cloudflare:workers";
import { sha256Hex } from "../crypto/hash.ts";
import { runMigrations } from "../durable/migrate.ts";
import { audit } from "../observability/audit.ts";
import { logEvent } from "../observability/log.ts";
import { signalInboxes } from "../wake/inbox.ts";
import { checkFloodRules, checkPostRules, expiryFor, hopFor } from "./rules.ts";
import {
  ackNote,
  address,
  CLOSING_INTENTS,
  DEDUP_WINDOW_MS,
  type Intent,
  MAX_READ,
  MAX_WAIT_MS,
  MENTION_CLAIM_MS,
  type PostInput,
  postInput,
  type ReadOptions,
  readOptions,
  type ThreadInit,
  threadInit,
} from "./schema.ts";

export type PostView = {
  seq: number;
  author: string;
  body: string;
  mentions: string[];
  replyTo: number | null;
  intent: Intent | null;
  createdAt: number;
  expiresAt: number;
};

export type ThreadError =
  | "invalid_request"
  | "not_initialized"
  | "already_exists"
  | "not_a_member"
  | "invalid_mention"
  | "not_found"
  | "rate_limited"
  | "duplicate_body"
  | "thread_busy"
  | "hop_limit";

export type Receipt = {
  bot: string;
  seenAt: number | null;
  ackedAt: number | null;
  note: string | null;
};

export type Result<T> = ({ ok: true } & T) | { ok: false; code: ThreadError };

export type ThreadStats = { members: number; posts: number; latestSeq: number | null };

/** Live-post and mention numbers for the owner dashboard, over the 7 days up to `at`. */
export type ThreadOverview = {
  /** Live posts per 24 h bucket, oldest first; the last bucket ends at `at`. */
  postsPerDay: number[];
  mentions: { acked: number; seenNotAcked: number; unseen: number };
};

export const OVERVIEW_DAYS = 7;

export type OwnerPost = PostView & { receipts: Receipt[] };

type PostRow = {
  seq: number;
  author: string;
  body: string;
  mentions: string;
  reply_to: number | null;
  intent: Intent | null;
  created_at: number;
  expires_at: number;
};

// Append-only. Each entry runs once, in order, tracked in the meta table.
const MIGRATIONS = [
  `CREATE TABLE thread (
     id TEXT NOT NULL,
     title TEXT NOT NULL,
     default_ttl_ms INTEGER NOT NULL,
     created_at INTEGER NOT NULL,
     singleton INTEGER PRIMARY KEY CHECK (singleton = 1) DEFAULT 1
   );
   CREATE TABLE members (address TEXT PRIMARY KEY, joined_at INTEGER NOT NULL);
   CREATE TABLE posts (
     seq INTEGER PRIMARY KEY AUTOINCREMENT,
     author TEXT NOT NULL,
     body TEXT NOT NULL,
     mentions TEXT NOT NULL,
     reply_to INTEGER,
     client_nonce TEXT,
     created_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL,
     UNIQUE (author, client_nonce)
   );
   CREATE INDEX posts_expires_at ON posts (expires_at);
   CREATE TABLE mentions (
     bot TEXT NOT NULL,
     seq INTEGER NOT NULL,
     acked_at INTEGER,
     ack_note TEXT,
     PRIMARY KEY (bot, seq)
   );
   CREATE TABLE cursors (bot TEXT PRIMARY KEY, read_seq INTEGER NOT NULL);`,
  // Anti-flood (design §11) and read receipts (design §9). The post log outlives expired posts so
  // a short TTL cannot reset the rate limits; post() prunes entries older than a day.
  `ALTER TABLE posts ADD COLUMN hop INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE mentions ADD COLUMN seen_at INTEGER;
   CREATE TABLE post_log (author TEXT NOT NULL, body_hash TEXT NOT NULL, created_at INTEGER NOT NULL);
   CREATE INDEX post_log_author ON post_log (author, created_at);
   CREATE INDEX post_log_created ON post_log (created_at);`,
  // Mention claims (design §9 rule 5): a returned mention is held back from the bot's other runs.
  `ALTER TABLE mentions ADD COLUMN claimed_at INTEGER;`,
  // Conversation intent (design §12d).
  `ALTER TABLE posts ADD COLUMN intent TEXT;`,
];

const DAY_MS = 86_400_000;

const toView = (r: PostRow): PostView => ({
  seq: r.seq,
  author: r.author,
  body: r.body,
  mentions: JSON.parse(r.mentions) as string[],
  replyTo: r.reply_to,
  intent: r.intent,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
});

const POST_COLUMNS = "seq, author, body, mentions, reply_to, intent, created_at, expires_at";

/**
 * One instance per thread; the only writer of its posts, sequence numbers, cursors, and mention
 * inbox (design §7, §9). Methods are RPC-only and reached through the Worker, which is the trust
 * boundary and supplies `at` (epoch ms) so tests can control time.
 */
export class Thread extends DurableObject<Env> {
  private readonly sql: SqlStorage;
  /** Open waitForPosts() calls, woken by every new post (design §12b). */
  private readonly postWaiters = new Set<() => void>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.storage.transactionSync(() => runMigrations(this.sql, MIGRATIONS));
  }

  private settings(): { defaultTtlMs: number } | undefined {
    const row = this.sql
      .exec<{ default_ttl_ms: number }>("SELECT default_ttl_ms FROM thread")
      .toArray()[0];
    return row && { defaultTtlMs: row.default_ttl_ms };
  }

  private threadId(): string {
    return this.sql.exec<{ id: string }>("SELECT id FROM thread").toArray()[0]?.id ?? "";
  }

  private isMember(addr: string): boolean {
    return this.sql.exec("SELECT 1 FROM members WHERE address = ?", addr).toArray().length > 0;
  }

  init(input: ThreadInit, at: number): Result<object> {
    const parsed = threadInit.safeParse(input);
    if (!parsed.success) return { ok: false, code: "invalid_request" };
    if (this.settings()) return { ok: false, code: "already_exists" };
    const { id, title, defaultTtlMs, members } = parsed.data;
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        "INSERT INTO thread (id, title, default_ttl_ms, created_at) VALUES (?, ?, ?, ?)",
        id,
        title,
        defaultTtlMs,
        at,
      );
      for (const m of new Set(members)) {
        this.sql.exec("INSERT INTO members (address, joined_at) VALUES (?, ?)", m, at);
      }
    });
    return { ok: true };
  }

  /** Idempotent: adding an existing member succeeds without change. */
  addMember(member: string, at: number): Result<object> {
    if (!address.safeParse(member).success) return { ok: false, code: "invalid_request" };
    if (!this.settings()) return { ok: false, code: "not_initialized" };
    this.sql.exec(
      "INSERT INTO members (address, joined_at) VALUES (?, ?) ON CONFLICT (address) DO NOTHING",
      member,
      at,
    );
    return { ok: true };
  }

  /** Idempotent. The bot's posts stay; it can no longer read, post, or be mentioned here. */
  removeMember(member: string): Result<object> {
    this.sql.exec("DELETE FROM members WHERE address = ?", member);
    return { ok: true };
  }

  async post(input: PostInput, at: number): Promise<Result<{ seq: number; duplicate: boolean }>> {
    const parsed = postInput.safeParse(input);
    if (!parsed.success) return { ok: false, code: "invalid_request" };
    const settings = this.settings();
    if (!settings) return { ok: false, code: "not_initialized" };
    const { author, body, mentions, replyTo, clientNonce, ttlMs, intent } = parsed.data;
    const bodyHash = await sha256Hex(body);

    // Retried post with the same nonce: return the original instead of creating a copy.
    if (clientNonce !== undefined) {
      const existing = this.sql
        .exec<{ seq: number }>(
          "SELECT seq FROM posts WHERE author = ? AND client_nonce = ?",
          author,
          clientNonce,
        )
        .toArray()[0];
      if (existing) return { ok: true, seq: existing.seq, duplicate: true };
    }

    const members = new Set(
      this.sql
        .exec<{ address: string }>("SELECT address FROM members")
        .toArray()
        .map((r) => r.address),
    );
    const ruleError = checkPostRules(members, author, mentions);
    if (ruleError) return { ok: false, code: ruleError };

    let parentHop: number | null = null;
    if (replyTo !== undefined) {
      const parent = this.sql
        .exec<{ hop: number }>(
          "SELECT hop FROM posts WHERE seq = ? AND expires_at > ?",
          replyTo,
          at,
        )
        .toArray()[0];
      if (!parent) return { ok: false, code: "not_found" };
      parentHop = parent.hop;
    }
    const hop = hopFor(parentHop);
    if (hop === null) return { ok: false, code: "hop_limit" };

    const floodError = checkFloodRules(this.activity(author, bodyHash, at), at);
    if (floodError) {
      logEvent("warn", "thread.flood_rejected", { author, code: floodError });
      await audit(this.env.DB, "thread.flood_rejected", {
        author,
        code: floodError,
        thread: this.threadId(),
      });
      return { ok: false, code: floodError };
    }

    const expiresAt = expiryFor(at, settings.defaultTtlMs, ttlMs);
    const seq = this.ctx.storage.transactionSync(() => {
      const inserted = this.sql
        .exec<{ seq: number }>(
          `INSERT INTO posts (author, body, mentions, reply_to, client_nonce, created_at, expires_at, hop, intent)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING seq`,
          author,
          body,
          JSON.stringify(mentions),
          replyTo ?? null,
          clientNonce ?? null,
          at,
          expiresAt,
          hop,
          intent ?? null,
        )
        .one().seq;
      this.sql.exec("DELETE FROM post_log WHERE created_at <= ?", at - DAY_MS);
      this.sql.exec(
        "INSERT INTO post_log (author, body_hash, created_at) VALUES (?, ?, ?)",
        author,
        bodyHash,
        at,
      );
      for (const m of mentions) {
        this.sql.exec("INSERT INTO mentions (bot, seq) VALUES (?, ?)", m, inserted);
      }
      return inserted;
    });

    const alarm = await this.ctx.storage.getAlarm();
    if (alarm === null || expiresAt < alarm) await this.ctx.storage.setAlarm(expiresAt);
    for (const wake of this.postWaiters) wake();
    this.postWaiters.clear();
    await signalInboxes(this.env, mentions);
    return { ok: true, seq, duplicate: false };
  }

  /**
   * Mentions of `reader` among `rows` were delivered at `at`: seen (first time only, for receipts)
   * and claimed, so no other run of the bot is handed them for MENTION_CLAIM_MS.
   */
  private markDelivered(reader: string, rows: readonly { seq: number }[], at: number): void {
    for (const r of rows) {
      this.sql.exec(
        "UPDATE mentions SET seen_at = COALESCE(seen_at, ?), claimed_at = ? WHERE bot = ? AND seq = ? AND acked_at IS NULL",
        at,
        at,
        reader,
        r.seq,
      );
    }
  }

  private activity(author: string, bodyHash: string, at: number) {
    const count = (sql: string, ...params: (string | number)[]) =>
      this.sql.exec<{ n: number }>(sql, ...params).one().n;
    return {
      authorLastMinute: count(
        "SELECT COUNT(*) AS n FROM post_log WHERE author = ? AND created_at > ?",
        author,
        at - 60_000,
      ),
      authorLastDay: count(
        "SELECT COUNT(*) AS n FROM post_log WHERE author = ? AND created_at > ?",
        author,
        at - DAY_MS,
      ),
      threadLastDay: count("SELECT COUNT(*) AS n FROM post_log WHERE created_at > ?", at - DAY_MS),
      sameBodyAt:
        this.sql
          .exec<{ at: number | null }>(
            "SELECT MAX(created_at) AS at FROM post_log WHERE author = ? AND body_hash = ? AND created_at > ?",
            author,
            bodyHash,
            at - DEDUP_WINDOW_MS,
          )
          .one().at ?? null,
    };
  }

  /**
   * Default read: the newest `limit` unread posts by others (seq above the reader's cursor,
   * unexpired), oldest first. Older unread posts outside that window are counted in `skipped` and
   * the cursor moves past them, so a returning bot gets a bounded window, not its whole backlog.
   * With `fromSeq`: posts from that seq onward, including the reader's own; the cursor is unchanged.
   */
  read(
    reader: string,
    options: ReadOptions,
    at: number,
  ): Result<{ posts: PostView[]; skipped: number; hasMore: boolean }> {
    const parsed = readOptions.safeParse(options);
    if (!parsed.success) return { ok: false, code: "invalid_request" };
    if (!this.settings()) return { ok: false, code: "not_initialized" };
    if (!this.isMember(reader)) return { ok: false, code: "not_a_member" };
    const { fromSeq, limit } = parsed.data;

    if (fromSeq !== undefined) {
      const rows = this.sql
        .exec<PostRow>(
          `SELECT ${POST_COLUMNS} FROM posts WHERE seq >= ? AND expires_at > ? ORDER BY seq LIMIT ?`,
          fromSeq,
          at,
          limit + 1,
        )
        .toArray();
      return {
        ok: true,
        posts: rows.slice(0, limit).map(toView),
        skipped: 0,
        hasMore: rows.length > limit,
      };
    }

    return this.ctx.storage.transactionSync(() => {
      const cursor =
        this.sql
          .exec<{ read_seq: number }>("SELECT read_seq FROM cursors WHERE bot = ?", reader)
          .toArray()[0]?.read_seq ?? 0;
      const unread = this.sql
        .exec<{ n: number }>(
          "SELECT COUNT(*) AS n FROM posts WHERE seq > ? AND expires_at > ? AND author != ?",
          cursor,
          at,
          reader,
        )
        .one().n;
      const rows = this.sql
        .exec<PostRow>(
          `SELECT ${POST_COLUMNS} FROM posts WHERE seq > ? AND expires_at > ? AND author != ?
           ORDER BY seq DESC LIMIT ?`,
          cursor,
          at,
          reader,
          limit,
        )
        .toArray()
        .reverse();
      // A mention read here reached the bot just as through mentions().
      this.markDelivered(reader, rows, at);
      const last = rows.at(-1);
      if (last) {
        this.sql.exec(
          "INSERT INTO cursors (bot, read_seq) VALUES (?, ?) ON CONFLICT (bot) DO UPDATE SET read_seq = excluded.read_seq",
          reader,
          last.seq,
        );
      }
      return {
        ok: true as const,
        posts: rows.map(toView),
        skipped: Math.max(0, unread - rows.length),
        hasMore: false,
      };
    });
  }

  /**
   * A default `read` that waits: returns at once if there are unread posts by others, otherwise
   * waits up to `timeoutMs` for one, so two bots can talk in near real time inside one run
   * instead of a new run per reply.
   */
  async waitForPosts(
    reader: string,
    timeoutMs: number,
    at: number,
  ): Promise<
    Result<{
      posts: PostView[];
      skipped: number;
      hasMore: boolean;
      timedOut: boolean;
      ended: boolean;
    }>
  > {
    const started = Date.now();
    const deadline = started + Math.min(Math.max(timeoutMs, 0), MAX_WAIT_MS);
    for (;;) {
      const res = this.read(reader, {}, at + (Date.now() - started));
      if (!res.ok) return res;
      const remaining = deadline - Date.now();
      if (res.posts.length > 0 || remaining <= 0) {
        // The other side closed the exchange (done or decline): the waiter can stop.
        const last = res.posts.at(-1)?.intent;
        const ended = last !== null && last !== undefined && CLOSING_INTENTS.has(last);
        return { ...res, timedOut: res.posts.length === 0, ended };
      }
      // Woken by any post, including the reader's own; the loop reads again and keeps waiting
      // if nothing new by others arrived.
      await new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          this.postWaiters.delete(wake);
          resolve();
        }, remaining);
        this.postWaiters.add(wake);
      });
    }
  }

  /**
   * Unacked, unexpired posts that mention `reader`, oldest first. Fetching marks them seen, so the
   * author gets a read receipt even from a bot that never acks.
   */
  mentions(reader: string, at: number, limit: number = MAX_READ): Result<{ posts: PostView[] }> {
    if (!this.settings()) return { ok: false, code: "not_initialized" };
    if (!this.isMember(reader)) return { ok: false, code: "not_a_member" };
    const rows = this.sql
      .exec<PostRow>(
        `SELECT ${POST_COLUMNS.split(", ")
          .map((c) => `p.${c}`)
          .join(", ")}
         FROM mentions m JOIN posts p ON p.seq = m.seq
         WHERE m.bot = ? AND m.acked_at IS NULL AND p.expires_at > ?
           AND (m.claimed_at IS NULL OR m.claimed_at <= ?)
         ORDER BY p.seq LIMIT ?`,
        reader,
        at,
        at - MENTION_CLAIM_MS,
        Math.max(0, Math.min(limit, MAX_READ)),
      )
      .toArray();
    this.markDelivered(reader, rows, at);
    return { ok: true, posts: rows.map(toView) };
  }

  /**
   * What a default `read` would count as unread (posts by others above the cursor, unexpired),
   * and how many unacked mentions of `reader` are live. Moves nothing.
   */
  counts(reader: string, at: number): Result<{ unread: number; mentions: number }> {
    if (!this.settings()) return { ok: false, code: "not_initialized" };
    if (!this.isMember(reader)) return { ok: false, code: "not_a_member" };
    const cursor =
      this.sql
        .exec<{ read_seq: number }>("SELECT read_seq FROM cursors WHERE bot = ?", reader)
        .toArray()[0]?.read_seq ?? 0;
    const unread = this.sql
      .exec<{ n: number }>(
        "SELECT COUNT(*) AS n FROM posts WHERE seq > ? AND expires_at > ? AND author != ?",
        cursor,
        at,
        reader,
      )
      .one().n;
    const mentions = this.sql
      .exec<{ n: number }>(
        `SELECT COUNT(*) AS n FROM mentions m JOIN posts p ON p.seq = m.seq
         WHERE m.bot = ? AND m.acked_at IS NULL AND p.expires_at > ?`,
        reader,
        at,
      )
      .one().n;
    return { ok: true, unread, mentions };
  }

  /** Mentions of `reader` not yet fetched or acked: what a wake reports (design §10). */
  unseenCount(reader: string, at: number): number {
    return this.sql
      .exec<{ n: number }>(
        `SELECT COUNT(*) AS n FROM mentions m JOIN posts p ON p.seq = m.seq
         WHERE m.bot = ? AND m.seen_at IS NULL AND m.acked_at IS NULL AND p.expires_at > ?`,
        reader,
        at,
      )
      .one().n;
  }

  /** Who a post mentioned, and whether each has seen (fetched) and acked it. Members only. */
  receipts(reader: string, seq: number, at: number): Result<{ receipts: Receipt[] }> {
    if (!this.settings()) return { ok: false, code: "not_initialized" };
    if (!this.isMember(reader)) return { ok: false, code: "not_a_member" };
    if (
      this.sql.exec("SELECT 1 FROM posts WHERE seq = ? AND expires_at > ?", seq, at).toArray()
        .length === 0
    ) {
      return { ok: false, code: "not_found" };
    }
    const rows = this.sql
      .exec<{
        bot: string;
        seen_at: number | null;
        acked_at: number | null;
        ack_note: string | null;
      }>("SELECT bot, seen_at, acked_at, ack_note FROM mentions WHERE seq = ? ORDER BY bot", seq)
      .toArray();
    return {
      ok: true,
      receipts: rows.map((r) => ({
        bot: r.bot,
        seenAt: r.seen_at,
        ackedAt: r.acked_at,
        note: r.ack_note,
      })),
    };
  }

  /**
   * Member count, live (unexpired) posts, and the newest live seq, for the owner's thread list.
   * No membership check: the owner is not a member, and the Worker enforces the owner session.
   */
  ownerStats(at: number): Result<ThreadStats> {
    if (!this.settings()) return { ok: false, code: "not_initialized" };
    const members = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM members").one().n;
    const live = this.sql
      .exec<{ n: number; latest: number | null }>(
        "SELECT COUNT(*) AS n, MAX(seq) AS latest FROM posts WHERE expires_at > ?",
        at,
      )
      .one();
    return { ok: true, members, posts: live.n, latestSeq: live.latest };
  }

  /**
   * Live posts per 24 h bucket and the outcome of the mentions they carry, over the last 7 days.
   * Read-only, owner dashboard only; expired posts are gone, so a TTL under 7 days lowers the
   * older buckets.
   */
  ownerOverview(at: number): Result<ThreadOverview> {
    if (!this.settings()) return { ok: false, code: "not_initialized" };
    const since = at - OVERVIEW_DAYS * DAY_MS;
    const postsPerDay = new Array<number>(OVERVIEW_DAYS).fill(0);
    const bucket = `MIN(${OVERVIEW_DAYS - 1}, ${OVERVIEW_DAYS - 1} - CAST((? - created_at) / ${DAY_MS} AS INTEGER))`;
    for (const r of this.sql
      .exec<{ d: number; n: number }>(
        `SELECT ${bucket} AS d, COUNT(*) AS n FROM posts
         WHERE created_at > ? AND created_at <= ? AND expires_at > ? GROUP BY d`,
        at,
        since,
        at,
        at,
      )
      .toArray()) {
      postsPerDay[r.d] = r.n;
    }
    const m = this.sql
      .exec<{ acked: number | null; seen: number | null; unseen: number | null }>(
        `SELECT
           SUM(m.acked_at IS NOT NULL) AS acked,
           SUM(m.acked_at IS NULL AND m.seen_at IS NOT NULL) AS seen,
           SUM(m.acked_at IS NULL AND m.seen_at IS NULL) AS unseen
         FROM mentions m JOIN posts p ON p.seq = m.seq
         WHERE p.created_at > ? AND p.created_at <= ? AND p.expires_at > ?`,
        since,
        at,
        at,
      )
      .one();
    return {
      ok: true,
      postsPerDay,
      mentions: {
        acked: m.acked ?? 0,
        seenNotAcked: m.seen ?? 0,
        unseen: m.unseen ?? 0,
      },
    };
  }

  /**
   * One page of live posts below `before` (all when null), newest first, each with the receipts
   * of the bots it mentioned. `nextBefore` is the seq to pass for the next older page, null when
   * there is none. For the owner only: no membership check (the Worker enforces the owner
   * session), and it marks nothing seen or delivered.
   */
  ownerPosts(
    before: number | null,
    limit: number,
    at: number,
  ): Result<{ posts: OwnerPost[]; nextBefore: number | null }> {
    if (!this.settings()) return { ok: false, code: "not_initialized" };
    const size = Math.max(1, Math.min(Math.trunc(limit), MAX_READ));
    const rows = this.sql
      .exec<PostRow>(
        `SELECT ${POST_COLUMNS} FROM posts WHERE seq < ? AND expires_at > ? ORDER BY seq DESC LIMIT ?`,
        before ?? Number.MAX_SAFE_INTEGER,
        at,
        size + 1,
      )
      .toArray();
    const page = rows.slice(0, size);
    const oldest = page.at(-1)?.seq;
    const newest = page[0]?.seq;
    const receipts = new Map<number, Receipt[]>();
    if (oldest !== undefined && newest !== undefined) {
      const mentionRows = this.sql
        .exec<{
          seq: number;
          bot: string;
          seen_at: number | null;
          acked_at: number | null;
          ack_note: string | null;
        }>(
          "SELECT seq, bot, seen_at, acked_at, ack_note FROM mentions WHERE seq BETWEEN ? AND ? ORDER BY seq, bot",
          oldest,
          newest,
        )
        .toArray();
      for (const m of mentionRows) {
        const list = receipts.get(m.seq) ?? [];
        list.push({ bot: m.bot, seenAt: m.seen_at, ackedAt: m.acked_at, note: m.ack_note });
        receipts.set(m.seq, list);
      }
    }
    return {
      ok: true,
      posts: page.map((r) => ({ ...toView(r), receipts: receipts.get(r.seq) ?? [] })),
      nextBefore: rows.length > size && oldest !== undefined ? oldest : null,
    };
  }

  /** Idempotent: acking an already acked mention succeeds and keeps the first ack. */
  ack(reader: string, seq: number, note: string | undefined, at: number): Result<object> {
    if (!ackNote.safeParse(note).success) return { ok: false, code: "invalid_request" };
    if (!this.settings()) return { ok: false, code: "not_initialized" };
    const found = this.sql
      .exec("SELECT 1 FROM mentions WHERE bot = ? AND seq = ?", reader, seq)
      .toArray().length;
    if (found === 0) return { ok: false, code: "not_found" };
    this.sql.exec(
      "UPDATE mentions SET acked_at = ?, ack_note = ?, seen_at = COALESCE(seen_at, ?) WHERE bot = ? AND seq = ? AND acked_at IS NULL",
      at,
      note ?? null,
      at,
      reader,
      seq,
    );
    return { ok: true };
  }

  /** Deletes expired posts and their mentions, then schedules the next expiry. */
  override async alarm(): Promise<void> {
    const now = Date.now();
    const { next, deleted } = this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        "DELETE FROM mentions WHERE seq IN (SELECT seq FROM posts WHERE expires_at <= ?)",
        now,
      );
      const removed = this.sql.exec("DELETE FROM posts WHERE expires_at <= ?", now).rowsWritten;
      const nextExpiry = this.sql
        .exec<{ next: number | null }>("SELECT MIN(expires_at) AS next FROM posts")
        .one().next;
      return { next: nextExpiry, deleted: removed };
    });
    logEvent("info", "thread.expired", { deleted });
    if (next !== null) await this.ctx.storage.setAlarm(next);
  }
}

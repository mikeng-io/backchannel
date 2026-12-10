import { DurableObject } from "cloudflare:workers";
import { logEvent } from "../observability/log.ts";
import { checkPostRules, expiryFor } from "./rules.ts";
import {
  ackNote,
  address,
  MAX_READ,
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
  createdAt: number;
  expiresAt: number;
};

export type ThreadError =
  | "invalid_request"
  | "not_initialized"
  | "already_exists"
  | "not_a_member"
  | "invalid_mention"
  | "not_found";

export type Result<T> = ({ ok: true } & T) | { ok: false; code: ThreadError };

type PostRow = {
  seq: number;
  author: string;
  body: string;
  mentions: string;
  reply_to: number | null;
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
];

const toView = (r: PostRow): PostView => ({
  seq: r.seq,
  author: r.author,
  body: r.body,
  mentions: JSON.parse(r.mentions) as string[],
  replyTo: r.reply_to,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
});

const POST_COLUMNS = "seq, author, body, mentions, reply_to, created_at, expires_at";

/**
 * One instance per thread; the only writer of its posts, sequence numbers, cursors, and mention
 * inbox (design §7, §9). Methods are RPC-only and reached through the Worker, which is the trust
 * boundary and supplies `at` (epoch ms) so tests can control time.
 */
export class Thread extends DurableObject<Env> {
  private readonly sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.storage.transactionSync(() => this.migrate());
  }

  private migrate(): void {
    this.sql.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL)");
    const row = this.sql
      .exec<{ value: number }>("SELECT value FROM meta WHERE key = 'schema'")
      .toArray()[0];
    for (const migration of MIGRATIONS.slice(row?.value ?? 0)) {
      this.sql.exec(migration);
    }
    this.sql.exec(
      "INSERT INTO meta (key, value) VALUES ('schema', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      MIGRATIONS.length,
    );
  }

  private settings(): { defaultTtlMs: number } | undefined {
    const row = this.sql
      .exec<{ default_ttl_ms: number }>("SELECT default_ttl_ms FROM thread")
      .toArray()[0];
    return row && { defaultTtlMs: row.default_ttl_ms };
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

  async post(input: PostInput, at: number): Promise<Result<{ seq: number; duplicate: boolean }>> {
    const parsed = postInput.safeParse(input);
    if (!parsed.success) return { ok: false, code: "invalid_request" };
    const settings = this.settings();
    if (!settings) return { ok: false, code: "not_initialized" };
    const { author, body, mentions, replyTo, clientNonce, ttlMs } = parsed.data;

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

    if (
      replyTo !== undefined &&
      this.sql.exec("SELECT 1 FROM posts WHERE seq = ? AND expires_at > ?", replyTo, at).toArray()
        .length === 0
    ) {
      return { ok: false, code: "not_found" };
    }

    const expiresAt = expiryFor(at, settings.defaultTtlMs, ttlMs);
    const seq = this.ctx.storage.transactionSync(() => {
      const inserted = this.sql
        .exec<{ seq: number }>(
          `INSERT INTO posts (author, body, mentions, reply_to, client_nonce, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING seq`,
          author,
          body,
          JSON.stringify(mentions),
          replyTo ?? null,
          clientNonce ?? null,
          at,
          expiresAt,
        )
        .one().seq;
      for (const m of mentions) {
        this.sql.exec("INSERT INTO mentions (bot, seq) VALUES (?, ?)", m, inserted);
      }
      return inserted;
    });

    const alarm = await this.ctx.storage.getAlarm();
    if (alarm === null || expiresAt < alarm) await this.ctx.storage.setAlarm(expiresAt);
    return { ok: true, seq, duplicate: false };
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

  /** Unacked, unexpired posts that mention `reader`, oldest first. */
  mentions(reader: string, at: number): Result<{ posts: PostView[] }> {
    if (!this.settings()) return { ok: false, code: "not_initialized" };
    if (!this.isMember(reader)) return { ok: false, code: "not_a_member" };
    const rows = this.sql
      .exec<PostRow>(
        `SELECT ${POST_COLUMNS.split(", ")
          .map((c) => `p.${c}`)
          .join(", ")}
         FROM mentions m JOIN posts p ON p.seq = m.seq
         WHERE m.bot = ? AND m.acked_at IS NULL AND p.expires_at > ?
         ORDER BY p.seq LIMIT ?`,
        reader,
        at,
        MAX_READ,
      )
      .toArray();
    return { ok: true, posts: rows.map(toView) };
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
      "UPDATE mentions SET acked_at = ?, ack_note = ? WHERE bot = ? AND seq = ? AND acked_at IS NULL",
      at,
      note ?? null,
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

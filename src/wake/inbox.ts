import { DurableObject } from "cloudflare:workers";
import { runMigrations } from "../durable/migrate.ts";
import { audit } from "../observability/audit.ts";
import { logEvent } from "../observability/log.ts";
import { MAX_WAIT_MS } from "../thread/schema.ts";
import { unseenMentions } from "./wake.ts";
import {
  DELIVERY_TIMEOUT_MS,
  nextDeliveryAt,
  retryDelay,
  type SignatureFormat,
  signatureHeaders,
} from "./webhook.ts";

export { MAX_WAIT_MS } from "../thread/schema.ts";

export type WebhookStatus = {
  url: string;
  format: SignatureFormat;
  failing: boolean;
  lastStatus: number | null;
  lastSentAt: number | null;
};

type WebhookRow = {
  bot: string;
  url: string;
  secret: string;
  pending: number;
  failures: number;
  last_sent_at: number | null;
  last_status: number | null;
  failing: number;
  format: SignatureFormat;
  signature_header: string | null;
  generation: number;
};

// Append-only. Each entry runs once, in order, tracked in the meta table. The first entry uses
// IF NOT EXISTS because v0.0.8 to v0.0.16 created these tables without migration tracking.
const MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS signal (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), version INTEGER NOT NULL);
       CREATE TABLE IF NOT EXISTS webhook (
         singleton INTEGER PRIMARY KEY CHECK (singleton = 1) DEFAULT 1,
         bot TEXT NOT NULL,
         url TEXT NOT NULL,
         secret TEXT NOT NULL,
         pending INTEGER NOT NULL DEFAULT 0,
         failures INTEGER NOT NULL DEFAULT 0,
         last_sent_at INTEGER,
         last_status INTEGER,
         failing INTEGER NOT NULL DEFAULT 0
       );`,
  `ALTER TABLE webhook ADD COLUMN format TEXT NOT NULL DEFAULT 'standard';
   ALTER TABLE webhook ADD COLUMN signature_header TEXT;`,
  // Delivery generation: bumped by every signal, so an alarm that started before a newer mention
  // does not clear the pending flag that mention set.
  `ALTER TABLE webhook ADD COLUMN generation INTEGER NOT NULL DEFAULT 0;`,
];

/**
 * One instance per bot address. It holds no messages: a counter that goes up whenever the bot is
 * mentioned, the open long-polls to wake when it does, and the bot's webhook with its delivery
 * state (design §10). Posts and mentions stay in the Thread DOs.
 */
export class Inbox extends DurableObject<Env> {
  private readonly waiters = new Set<() => void>();
  private readonly sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.storage.transactionSync(() => runMigrations(this.sql, MIGRATIONS));
  }

  version(): number {
    return (
      this.sql.exec<{ version: number }>("SELECT version FROM signal").toArray()[0]?.version ?? 0
    );
  }

  private webhook(): WebhookRow | undefined {
    return this.sql.exec<WebhookRow>("SELECT * FROM webhook").toArray()[0];
  }

  async signal(): Promise<void> {
    this.sql.exec(
      "INSERT INTO signal (singleton, version) VALUES (1, 1) ON CONFLICT (singleton) DO UPDATE SET version = version + 1",
    );
    for (const wake of this.waiters) wake();
    this.waiters.clear();

    const hook = this.webhook();
    if (!hook) return;
    this.sql.exec("UPDATE webhook SET pending = 1, generation = generation + 1");
    // An alarm already set is a merged delivery or a retry backoff; this mention rides on it.
    if ((await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(nextDeliveryAt(Date.now(), hook.last_sent_at));
    }
  }

  /** Resolves true as soon as the version passes `since`, or false after `timeoutMs`. */
  async wait(since: number, timeoutMs: number): Promise<boolean> {
    if (this.version() > since) return true;
    const ms = Math.min(Math.max(timeoutMs, 0), MAX_WAIT_MS);
    if (ms === 0) return false;
    return new Promise<boolean>((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        this.waiters.delete(wake);
        resolve(false);
      }, ms);
      this.waiters.add(wake);
    });
  }

  /** Sets or replaces the webhook; delivery state starts fresh. */
  async setWebhook(
    bot: string,
    url: string,
    secret: string,
    format: SignatureFormat,
    signatureHeader: string | null,
  ): Promise<void> {
    this.sql.exec(
      `INSERT INTO webhook (singleton, bot, url, secret, format, signature_header)
       VALUES (1, ?, ?, ?, ?, ?)
       ON CONFLICT (singleton) DO UPDATE SET bot = excluded.bot, url = excluded.url,
         secret = excluded.secret, format = excluded.format,
         signature_header = excluded.signature_header, pending = 0, failures = 0,
         last_sent_at = NULL, last_status = NULL, failing = 0`,
      bot,
      url,
      secret,
      format,
      signatureHeader,
    );
    await this.ctx.storage.deleteAlarm();
  }

  async clearWebhook(): Promise<void> {
    this.sql.exec("DELETE FROM webhook");
    await this.ctx.storage.deleteAlarm();
  }

  webhookStatus(): WebhookStatus | null {
    const hook = this.webhook();
    return hook
      ? {
          url: hook.url,
          format: hook.format,
          failing: hook.failing === 1,
          lastStatus: hook.last_status,
          lastSentAt: hook.last_sent_at,
        }
      : null;
  }

  /**
   * Finishes a delivery attempt made for `generation`. A signal that arrived meanwhile bumped the
   * generation: its mention is still pending, so the pending flag stays and a delivery is armed.
   */
  private async settle(
    generation: number,
    update: { failures: number; failing?: boolean; lastSentAt?: number; lastStatus?: number },
  ): Promise<boolean> {
    const current = this.webhook();
    if (!current) return false;
    const newer = current.generation !== generation;
    this.sql.exec(
      `UPDATE webhook SET pending = ?, failures = ?, failing = COALESCE(?, failing),
         last_sent_at = COALESCE(?, last_sent_at), last_status = COALESCE(?, last_status)`,
      newer ? 1 : 0,
      update.failures,
      update.failing === undefined ? null : update.failing ? 1 : 0,
      update.lastSentAt ?? null,
      update.lastStatus ?? null,
    );
    if (newer) {
      await this.ctx.storage.setAlarm(
        nextDeliveryAt(Date.now(), update.lastSentAt ?? current.last_sent_at),
      );
    }
    return newer;
  }

  /** Delivers one merged wake, or retries a failed one. */
  override async alarm(): Promise<void> {
    const hook = this.webhook();
    if (!hook || hook.pending === 0) return;
    const now = Date.now();
    let unseen: number;
    try {
      unseen = await unseenMentions(this.env, hook.bot, now);
    } catch {
      // Counting failed (a Thread DO unavailable): treat it as a failed attempt so the retry
      // schedule still applies.
      await this.fail(hook, 0);
      return;
    }
    if (unseen === 0) {
      // Already delivered another way (mentions, read, or a long-poll); nothing to wake.
      await this.settle(hook.generation, { failures: 0 });
      return;
    }

    const id = `msg_${crypto.randomUUID()}`;
    const timestamp = Math.floor(now / 1000);
    const body = JSON.stringify({
      type: "mention.waiting",
      timestamp: new Date(now).toISOString(),
      data: { bot: hook.bot, unseen },
    });
    let status = 0;
    try {
      const res = await fetch(hook.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(await signatureHeaders(
            hook.format,
            hook.signature_header,
            hook.secret,
            id,
            timestamp,
            body,
          )),
        },
        body,
        redirect: "manual",
        signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
      });
      status = res.status;
    } catch {
      status = 0;
    }

    if (status >= 200 && status < 300) {
      await this.settle(hook.generation, {
        failures: 0,
        failing: false,
        lastSentAt: now,
        lastStatus: status,
      });
      logEvent("info", "webhook.delivered", { bot: hook.bot, status, unseen });
      return;
    }
    await this.fail(hook, status);
  }

  private async fail(hook: WebhookRow, status: number): Promise<void> {
    const failures = hook.failures + 1;
    const delay = retryDelay(failures);
    if (delay === null) {
      // Gives up on this delivery; a mention that arrived meanwhile still gets its own.
      await this.settle(hook.generation, { failures: 0, failing: true, lastStatus: status });
      logEvent("warn", "webhook.failed", { bot: hook.bot, status, attempts: failures });
      await audit(this.env.DB, "webhook.failed", { bot: hook.bot, status, attempts: failures });
      return;
    }
    this.sql.exec("UPDATE webhook SET failures = ?, last_status = ?", failures, status);
    logEvent("warn", "webhook.retry", { bot: hook.bot, status, attempt: failures });
    await this.ctx.storage.setAlarm(Date.now() + delay);
  }
}

export const inboxStub = (env: Env, bot: string) => env.INBOX.get(env.INBOX.idFromName(bot));

/**
 * Wakes the mentioned bots. A failed signal never fails the post: the mention is already stored
 * and the bot's next check finds it.
 */
export async function signalInboxes(env: Env, bots: readonly string[]): Promise<void> {
  // async, so a stub that throws while being created is a rejection here, not an exception that
  // escapes after the post was stored.
  const results = await Promise.allSettled(bots.map(async (bot) => inboxStub(env, bot).signal()));
  results.forEach((r, i) => {
    if (r.status === "rejected") logEvent("warn", "wake.signal_failed", { bot: bots[i] ?? "" });
  });
}

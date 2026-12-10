import { DurableObject } from "cloudflare:workers";
import { logEvent } from "../observability/log.ts";
import { MAX_WAIT_MS } from "../thread/schema.ts";
import { unseenMentions } from "./wake.ts";
import { DELIVERY_TIMEOUT_MS, nextDeliveryAt, retryDelay, signWebhook } from "./webhook.ts";

export { MAX_WAIT_MS } from "../thread/schema.ts";

export type WebhookStatus = {
  url: string;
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
};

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
    this.sql.exec(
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
    );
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
    this.sql.exec("UPDATE webhook SET pending = 1");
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
  async setWebhook(bot: string, url: string, secret: string): Promise<void> {
    this.sql.exec(
      `INSERT INTO webhook (singleton, bot, url, secret) VALUES (1, ?, ?, ?)
       ON CONFLICT (singleton) DO UPDATE SET bot = excluded.bot, url = excluded.url,
         secret = excluded.secret, pending = 0, failures = 0, last_sent_at = NULL,
         last_status = NULL, failing = 0`,
      bot,
      url,
      secret,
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
          failing: hook.failing === 1,
          lastStatus: hook.last_status,
          lastSentAt: hook.last_sent_at,
        }
      : null;
  }

  /** Delivers one merged wake, or retries a failed one. */
  override async alarm(): Promise<void> {
    const hook = this.webhook();
    if (!hook || hook.pending === 0) return;
    const now = Date.now();
    const unseen = await unseenMentions(this.env, hook.bot, now);
    if (unseen === 0) {
      // Already fetched by another route (a poll or long-poll); nothing to wake.
      this.sql.exec("UPDATE webhook SET pending = 0, failures = 0");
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
          "webhook-id": id,
          "webhook-timestamp": String(timestamp),
          "webhook-signature": await signWebhook(hook.secret, id, timestamp, body),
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
      this.sql.exec(
        "UPDATE webhook SET pending = 0, failures = 0, failing = 0, last_sent_at = ?, last_status = ?",
        now,
        status,
      );
      logEvent("info", "webhook.delivered", { bot: hook.bot, status, unseen });
      return;
    }

    const failures = hook.failures + 1;
    const delay = retryDelay(failures);
    if (delay === null) {
      this.sql.exec(
        "UPDATE webhook SET pending = 0, failures = 0, failing = 1, last_status = ?",
        status,
      );
      logEvent("warn", "webhook.failed", { bot: hook.bot, status, attempts: failures });
      return;
    }
    this.sql.exec("UPDATE webhook SET failures = ?, last_status = ?", failures, status);
    logEvent("warn", "webhook.retry", { bot: hook.bot, status, attempt: failures });
    await this.ctx.storage.setAlarm(now + delay);
  }
}

export const inboxStub = (env: Env, bot: string) => env.INBOX.get(env.INBOX.idFromName(bot));

/**
 * Wakes the mentioned bots. A failed signal never fails the post: the mention is already stored
 * and the bot's next check finds it.
 */
export async function signalInboxes(env: Env, bots: readonly string[]): Promise<void> {
  const results = await Promise.allSettled(bots.map((bot) => inboxStub(env, bot).signal()));
  results.forEach((r, i) => {
    if (r.status === "rejected") logEvent("warn", "wake.signal_failed", { bot: bots[i] ?? "" });
  });
}

import { DurableObject } from "cloudflare:workers";
import { logEvent } from "../observability/log.ts";

export const MAX_WAIT_MS = 25_000;

/**
 * One instance per bot address. It holds no messages, only a counter that goes up whenever the
 * bot is mentioned, and the open waits to wake when it does (design §10). Posts and mentions stay
 * in the Thread DOs.
 */
export class Inbox extends DurableObject<Env> {
  private readonly waiters = new Set<() => void>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS signal (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), version INTEGER NOT NULL)",
    );
  }

  version(): number {
    return (
      this.ctx.storage.sql.exec<{ version: number }>("SELECT version FROM signal").toArray()[0]
        ?.version ?? 0
    );
  }

  signal(): void {
    this.ctx.storage.sql.exec(
      "INSERT INTO signal (singleton, version) VALUES (1, 1) ON CONFLICT (singleton) DO UPDATE SET version = version + 1",
    );
    for (const wake of this.waiters) wake();
    this.waiters.clear();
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

import { z } from "zod";
import type { Scope } from "./scopes.ts";

export { SCOPES, type Scope } from "./scopes.ts";

/** Coding-session clients never receive these (design §12b). */
const CLIENT_FORBIDDEN: ReadonlySet<Scope> = new Set(["invite", "admin:threads"]);

export const botKind = z.enum(["self", "vendor", "client"]);
export type BotKind = z.infer<typeof botKind>;

export const botHandle = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);

export type Bot = {
  address: string;
  displayName: string;
  kind: BotKind;
  scopes: Scope[];
};

export function allowedScopes(kind: BotKind, requested: readonly Scope[]): Scope[] {
  const unique = [...new Set(requested)];
  return kind === "client" ? unique.filter((s) => !CLIENT_FORBIDDEN.has(s)) : unique;
}

/** Suggests a handle from a self-asserted client name; the owner confirms or edits it. */
export function suggestHandle(clientName: string): string {
  const slug = clientName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63);
  return slug.length > 0 ? slug : "bot";
}

/** Creates the bot, or re-pairs an existing address to a new client with new scopes. */
export async function pairBot(
  db: D1Database,
  bot: Bot & { clientId: string },
  now: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO bots (address, display_name, kind, scopes, client_id, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'active', ?)
       ON CONFLICT (address) DO UPDATE SET
         display_name = excluded.display_name, kind = excluded.kind, scopes = excluded.scopes,
         client_id = excluded.client_id, status = 'active', revoked_at = NULL`,
    )
    .bind(bot.address, bot.displayName, bot.kind, JSON.stringify(bot.scopes), bot.clientId, now)
    .run();
}

/** The active bot at `address`, with the OAuth client that currently holds it. */
export async function activeBot(
  db: D1Database,
  address: string,
): Promise<(Bot & { clientId: string }) | null> {
  const row = await db
    .prepare(
      "SELECT address, display_name, kind, scopes, client_id FROM bots WHERE address = ? AND status = 'active'",
    )
    .bind(address)
    .first<{
      address: string;
      display_name: string;
      kind: BotKind;
      scopes: string;
      client_id: string;
    }>();
  return (
    row && {
      address: row.address,
      displayName: row.display_name,
      kind: row.kind,
      scopes: JSON.parse(row.scopes) as Scope[],
      clientId: row.client_id,
    }
  );
}

/**
 * Marks the bot revoked and drops its wake token: the D1 half of retireAddress()
 * (registry/retire.ts). Pairing the same address again (owner approval) reactivates it.
 */
export async function retireBot(db: D1Database, address: string, now: number): Promise<void> {
  await db.batch([
    db
      .prepare("UPDATE bots SET status = 'revoked', revoked_at = ? WHERE address = ?")
      .bind(now, address),
    db.prepare("DELETE FROM wake_tokens WHERE bot = ?").bind(address),
  ]);
}

export const displayName = z
  .string()
  .trim()
  .min(1)
  .max(64)
  // Unicode "Cc" covers U+0000–U+001F and U+007F–U+009F.
  .refine((s) => !/\p{Cc}/u.test(s), "control characters");

export async function setDisplayName(db: D1Database, address: string, name: string): Promise<void> {
  await db.prepare("UPDATE bots SET display_name = ? WHERE address = ?").bind(name, address).run();
}

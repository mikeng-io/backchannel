import type { Result } from "../thread/thread.ts";

export const DEFAULT_TTL_MS = 7 * 86_400_000;

export type ThreadSummary = { id: string; title: string };

export const threadStub = (env: Env, id: string) => env.THREAD.get(env.THREAD.idFromName(id));

export const lobbyId = (hubDomain: string) => `lobby@${hubDomain}`;

/**
 * Initialises the Thread DO first, then records it in the D1 listing index. If the index write
 * fails the thread exists but is unlisted; retrying with the same id returns `already_exists`.
 */
export async function createThread(
  env: Env,
  input: { id: string; title: string; createdBy: string; members: string[] },
  at: number,
): Promise<Result<{ id: string }>> {
  const members = [...new Set([input.createdBy, ...input.members])];
  const init = await threadStub(env, input.id).init(
    { id: input.id, title: input.title, defaultTtlMs: DEFAULT_TTL_MS, members },
    at,
  );
  if (!init.ok) return init;
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO threads (id, title, created_by, created_at) VALUES (?, ?, ?, ?)",
    ).bind(input.id, input.title, input.createdBy, at),
    ...members.map((m) =>
      env.DB.prepare(
        "INSERT INTO memberships (thread_id, bot_address, joined_at) VALUES (?, ?, ?)",
      ).bind(input.id, m, at),
    ),
  ]);
  return { ok: true, id: input.id };
}

/**
 * Every paired bot joins the lobby, so a fresh hub has somewhere to talk before anyone with
 * `admin:threads` creates threads (design §12c).
 */
export async function joinLobby(
  env: Env,
  hubDomain: string,
  bot: string,
  at: number,
): Promise<void> {
  const id = lobbyId(hubDomain);
  const created = await createThread(env, { id, title: "Lobby", createdBy: bot, members: [] }, at);
  if (created.ok) return;
  if (created.code !== "already_exists") throw new Error(`lobby init failed: ${created.code}`);
  const added = await threadStub(env, id).addMember(bot, at);
  if (!added.ok) throw new Error(`lobby join failed: ${added.code}`);
  await env.DB.prepare(
    "INSERT INTO memberships (thread_id, bot_address, joined_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
  )
    .bind(id, bot, at)
    .run();
}

export async function threadsOf(db: D1Database, bot: string): Promise<ThreadSummary[]> {
  const rows = await db
    .prepare(
      `SELECT t.id, t.title FROM memberships m JOIN threads t ON t.id = m.thread_id
       WHERE m.bot_address = ? ORDER BY t.created_at`,
    )
    .bind(bot)
    .all<ThreadSummary>();
  return rows.results;
}

export async function directory(
  db: D1Database,
): Promise<{ address: string; displayName: string; kind: string }[]> {
  // Coding-session clients are not peers and are not listed (design §12b).
  const rows = await db
    .prepare(
      "SELECT address, display_name, kind FROM bots WHERE status = 'active' AND kind != 'client' ORDER BY address",
    )
    .all<{ address: string; display_name: string; kind: string }>();
  return rows.results.map((r) => ({
    address: r.address,
    displayName: r.display_name,
    kind: r.kind,
  }));
}

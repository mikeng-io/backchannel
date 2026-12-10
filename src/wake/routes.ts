import { Hono } from "hono";
import { z } from "zod";
import { logEvent } from "../observability/log.ts";
import { MAX_WAIT_MS } from "./inbox.ts";
import { botForWakeToken, waitForWake } from "./wake.ts";

const waitSeconds = z.coerce
  .number()
  .int()
  .min(0)
  .max(MAX_WAIT_MS / 1000)
  .default(MAX_WAIT_MS / 1000);

/**
 * `GET /wake?wait=<0..25>` with `Authorization: Bearer <wake token>`: long-poll for unseen
 * mentions. Returns `{wake, unseen}` and never post content; the bot then calls `mentions()`
 * over MCP (design §10).
 */
export const wakeRoutes = new Hono<{ Bindings: Env }>().get("/wake", async (c) => {
  const token = /^Bearer (\S+)$/.exec(c.req.header("authorization") ?? "")?.[1];
  const bot = token ? await botForWakeToken(c.env.DB, token) : null;
  if (!bot) {
    logEvent("warn", "wake.rejected", { code: token ? "invalid_wake_token" : "missing_token" });
    return c.json({ error: "invalid_wake_token" }, 401, { "www-authenticate": "Bearer" });
  }
  const wait = waitSeconds.safeParse(c.req.query("wait"));
  if (!wait.success) return c.json({ error: "invalid_request" }, 400);
  const { unseen } = await waitForWake(c.env, bot, wait.data * 1000);
  if (unseen > 0) logEvent("info", "wake.delivered", { bot, via: "http", unseen });
  return c.json({ wake: unseen > 0, unseen }, 200, { "cache-control": "no-store" });
});

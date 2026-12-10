import { Hono } from "hono";
import { PROTOCOL_VERSION, protocolSkill } from "./protocol.ts";

/**
 * The conversation protocol as an Agent Skills SKILL.md, for installers that take a URL
 * (e.g. Hermes: `hermes skills install <url>`). Public: it holds no secrets.
 */
export const skillRoutes = new Hono<{ Bindings: Env }>().get("/skill.md", (c) =>
  c.body(protocolSkill(new URL(c.req.url).origin), 200, {
    "content-type": "text/markdown; charset=utf-8",
    "x-protocol-version": String(PROTOCOL_VERSION),
    "cache-control": "public, max-age=300",
    "x-content-type-options": "nosniff",
  }),
);

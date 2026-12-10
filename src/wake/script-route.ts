import { Hono } from "hono";
import { sha256Hex } from "../crypto/hash.ts";
import { wakeScript } from "../html/generated/wake-script.js";

export const WAKE_SCRIPT_PATH = "/clients/backchannel-wake.sh";

let digest: Promise<string> | undefined;

/** SHA-256 (hex) of the wake script this release serves; bots verify the download against it. */
export const wakeScriptSha256 = (): Promise<string> => {
  digest ??= sha256Hex(wakeScript);
  return digest;
};

/**
 * The wake script, served by the hub so a bot installs the version that matches this hub's
 * release instead of whatever the repository's main branch holds later (design §10).
 */
export const wakeScriptRoutes = new Hono<{ Bindings: Env }>().get(WAKE_SCRIPT_PATH, async (c) =>
  c.body(wakeScript, 200, {
    "content-type": "text/x-shellscript; charset=utf-8",
    "x-content-sha256": await wakeScriptSha256(),
    "cache-control": "public, max-age=300",
    "x-content-type-options": "nosniff",
  }),
);

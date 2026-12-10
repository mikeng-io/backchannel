// Idempotent first deploy for agents and humans with a shell. See docs/design/v1.md §17.
// Usage: bun run setup [--rotate-setup-code]
// Auth: CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID, or a prior `wrangler login`.

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import {
  claimLink,
  configHasDatabaseId,
  configHasKvId,
  DATABASE_NAME,
  findDatabaseId,
  findKvId,
  hasSecret,
  KV_TITLE,
  parseWorkersDevUrl,
  withDatabaseId,
  withKvId,
} from "./setup-steps.ts";

const CONFIG_PATH = "wrangler.jsonc";
const rotate = process.argv.includes("--rotate-setup-code");

function wrangler(args: string[], input?: string): string {
  const res = spawnSync("bunx", ["wrangler", ...args], {
    encoding: "utf8",
    input,
    env: { ...process.env, CI: "true" }, // non-interactive: no confirmation prompts
  });
  if (res.status !== 0) {
    throw new Error(`wrangler ${args.join(" ")} failed:\n${res.stderr || res.stdout}`);
  }
  return res.stdout;
}

function step(label: string): void {
  console.info(`\n» ${label}`);
}

function ensureDatabase(): void {
  const config = readFileSync(CONFIG_PATH, "utf8");
  if (configHasDatabaseId(config)) {
    console.info("  D1 database already in wrangler.jsonc");
    return;
  }
  let id = findDatabaseId(wrangler(["d1", "list", "--json"]), DATABASE_NAME);
  if (id === undefined) {
    wrangler(["d1", "create", DATABASE_NAME]);
    id = findDatabaseId(wrangler(["d1", "list", "--json"]), DATABASE_NAME);
  }
  if (id === undefined) {
    throw new Error(`D1 database "${DATABASE_NAME}" not found after create`);
  }
  writeFileSync(CONFIG_PATH, withDatabaseId(config, DATABASE_NAME, id));
  console.info(`  using D1 database ${id} (written to wrangler.jsonc)`);
}

function ensureKvNamespace(): void {
  const config = readFileSync(CONFIG_PATH, "utf8");
  if (configHasKvId(config)) {
    console.info("  OAuth KV namespace already in wrangler.jsonc");
    return;
  }
  let id = findKvId(wrangler(["kv", "namespace", "list"]), KV_TITLE);
  if (id === undefined) {
    wrangler(["kv", "namespace", "create", KV_TITLE]);
    id = findKvId(wrangler(["kv", "namespace", "list"]), KV_TITLE);
  }
  if (id === undefined) {
    throw new Error(`KV namespace "${KV_TITLE}" not found after create`);
  }
  writeFileSync(CONFIG_PATH, withKvId(config, id));
  console.info(`  using KV namespace ${id} (written to wrangler.jsonc)`);
}

async function checkHealth(url: string): Promise<unknown> {
  // A fresh workers.dev route can take a few seconds to serve.
  for (let attempt = 1; attempt <= 10; attempt++) {
    const res = await fetch(`${url}/health`).catch(() => undefined);
    if (res?.ok) return res.json();
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error(`${url}/health did not return 200 within 30 s`);
}

async function main(): Promise<void> {
  step("Checking Cloudflare authentication");
  wrangler(["whoami"]);

  step("Ensuring D1 database");
  ensureDatabase();

  step("Ensuring OAuth KV namespace");
  ensureKvNamespace();

  step("Applying migrations");
  wrangler(["d1", "migrations", "apply", "DB", "--remote"]);

  step("Deploying Worker");
  const url = parseWorkersDevUrl(wrangler(["deploy"]));
  if (url === undefined) {
    throw new Error("deployed, but no workers.dev URL in wrangler output; check the dashboard");
  }

  step("Ensuring setup code");
  let newCode: string | undefined;
  if (rotate || !hasSecret(wrangler(["secret", "list", "--format", "json"]), "SETUP_CODE")) {
    newCode = randomBytes(24).toString("base64url");
    wrangler(["secret", "put", "SETUP_CODE"], newCode);
  } else {
    console.info("  SETUP_CODE already set (use --rotate-setup-code to replace it)");
  }

  step("Verifying deployment");
  console.info(`  ${JSON.stringify(await checkHealth(url))}`);

  console.info(`\nBackchannel is live: ${url}`);
  if (newCode !== undefined) {
    console.info(
      `Claim it by opening this one-time link and creating a passkey:\n\n  ${claimLink(url, newCode)}\n`,
    );
    console.info(
      "It is shown once. If you are an agent, send it to your owner and do not open it yourself.",
    );
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});

// Deploys a Backchannel release using only the Cloudflare REST API: no wrangler, no repository,
// no Docker. Runs on Node.js 20+ or Bun. Published as backchannel-deploy.mjs with each release.
//
//   CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… node backchannel-deploy.mjs
//     [--release <path-or-url>]   default: the latest GitHub release
//     [--name <worker-name>]      default: backchannel
//     [--rotate-setup-code]
//
// Idempotent: re-running upgrades the Worker and applies new migrations, keeping data and the
// setup code. See INSTALL.md for the same steps as plain HTTP calls.

import { readFile } from "node:fs/promises";
import {
  base64url,
  claimLink,
  D1_MIGRATIONS_TABLE,
  doMigrationsPayload,
  healthShowsVersion,
  migrationQuery,
  parseRelease,
  pendingD1Migrations,
  type Release,
  resourceNames,
  workerMetadata,
  workersDevUrl,
} from "./deploy-plan.ts";

const LATEST_RELEASE =
  "https://github.com/mikeng-io/backchannel/releases/latest/download/backchannel-release.json";
const API = "https://api.cloudflare.com/client/v4";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

type Envelope<T> = {
  success: boolean;
  errors: { code: number; message: string }[];
  result: T;
  result_info?: { page: number; total_pages: number };
};

class CloudflareError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function client(token: string, account: string) {
  return async function cf<T>(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Envelope<T>> {
    const isForm = body instanceof FormData;
    const res = await fetch(`${API}/accounts/${account}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined || isForm ? {} : { "content-type": "application/json" }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: isForm ? body : JSON.stringify(body) }),
    });
    const data = (await res.json()) as Envelope<T>;
    if (!res.ok || !data.success) {
      const detail = data.errors?.map((e) => `${e.code} ${e.message}`).join("; ") || res.statusText;
      throw new CloudflareError(res.status, `${method} ${path}: ${detail}`);
    }
    return data;
  };
}

type Cf = ReturnType<typeof client>;

async function loadRelease(source: string): Promise<Release> {
  const text = /^https?:\/\//.test(source)
    ? await (await fetch(source, { redirect: "follow" })).text()
    : await readFile(source, "utf8");
  return parseRelease(JSON.parse(text));
}

async function ensureDatabase(cf: Cf, name: string): Promise<string> {
  const found = await cf<{ uuid: string; name: string }[]>(
    "GET",
    `/d1/database?name=${encodeURIComponent(name)}`,
  );
  const existing = found.result.find((d) => d.name === name);
  if (existing) return existing.uuid;
  return (await cf<{ uuid: string }>("POST", "/d1/database", { name })).result.uuid;
}

async function ensureKv(cf: Cf, title: string): Promise<string> {
  for (let page = 1; ; page++) {
    const res = await cf<{ id: string; title: string }[]>(
      "GET",
      `/storage/kv/namespaces?per_page=100&page=${page}`,
    );
    const hit = res.result.find((n) => n.title === title);
    if (hit) return hit.id;
    if (!res.result_info || page >= res.result_info.total_pages) break;
  }
  return (await cf<{ id: string }>("POST", "/storage/kv/namespaces", { title })).result.id;
}

async function migrateDatabase(cf: Cf, databaseId: string, release: Release): Promise<string[]> {
  const query = (sql: string) =>
    cf<{ results: { name: string }[] }[]>("POST", `/d1/database/${databaseId}/query`, { sql });
  await query(D1_MIGRATIONS_TABLE);
  const applied =
    (await query(`SELECT name FROM "d1_migrations" ORDER BY id`)).result[0]?.results ?? [];
  const pending = pendingD1Migrations(
    release.d1.migrations,
    applied.map((r) => r.name),
  );
  for (const m of pending) await query(migrationQuery(m));
  return pending.map((m) => m.name);
}

async function deployedScript(cf: Cf, script: string) {
  try {
    const res = await cf<{ default_environment: { script?: { migration_tag?: string } } }>(
      "GET",
      `/workers/services/${script}`,
    );
    const secrets = await cf<{ name: string }[]>("GET", `/workers/scripts/${script}/secrets`);
    return {
      migrationTag: res.result.default_environment.script?.migration_tag ?? null,
      secrets: secrets.result.map((s) => s.name),
    };
  } catch (err) {
    if (err instanceof CloudflareError && err.status === 404) return null;
    throw err;
  }
}

// Edge locations can serve the previous version for a few seconds after an upload, so success
// means /health reports the version just deployed, not merely a 200.
async function checkHealth(url: string, version: string): Promise<unknown> {
  let last: unknown;
  for (let attempt = 1; attempt <= 20; attempt++) {
    const res = await fetch(`${url}/health`, { cache: "no-store" }).catch(() => undefined);
    if (res?.ok) {
      last = await res.json();
      if (healthShowsVersion(last, version)) return last;
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error(
    `${url}/health did not report version ${version} within 60 s (last: ${JSON.stringify(last)})`,
  );
}

const step = (label: string) => console.info(`\n» ${label}`);

async function main(): Promise<void> {
  const cf = client(requireEnv("CLOUDFLARE_API_TOKEN"), requireEnv("CLOUDFLARE_ACCOUNT_ID"));
  const release = await loadRelease(arg("--release") ?? LATEST_RELEASE);
  const script = arg("--name") ?? release.worker.defaultName;
  const names = resourceNames(script);
  console.info(`Backchannel ${release.version} → Worker "${script}"`);

  step("Checking workers.dev subdomain");
  const subdomain = (await cf<{ subdomain: string }>("GET", "/workers/subdomain")).result.subdomain;
  if (!subdomain)
    throw new Error(
      "this account has no workers.dev subdomain; open Workers in the dashboard once to create it",
    );

  step("Ensuring D1 database");
  const databaseId = await ensureDatabase(cf, names.database);

  step("Ensuring KV namespaces");
  const kv: Record<string, string> = {};
  for (const k of release.kv) kv[k.binding] = await ensureKv(cf, names.kvTitle(k.suffix));

  step("Applying database migrations");
  const applied = await migrateDatabase(cf, databaseId, release);
  console.info(applied.length ? `  applied ${applied.join(", ")}` : "  up to date");

  step("Uploading Worker");
  const existing = await deployedScript(cf, script);
  const newSecrets: Record<string, string> = {};
  for (const name of release.secrets) {
    if (!existing?.secrets.includes(name) || process.argv.includes("--rotate-setup-code")) {
      newSecrets[name] = base64url(crypto.getRandomValues(new Uint8Array(24)));
    }
  }
  const form = new FormData();
  const metadata = workerMetadata(
    release,
    { databaseId, kv },
    {
      scriptExists: existing !== null,
      newSecrets,
      doMigrations: doMigrationsPayload(
        release.worker.doMigrations,
        existing?.migrationTag ?? null,
      ),
    },
  );
  form.set("metadata", JSON.stringify(metadata));
  for (const m of release.modules) {
    form.set(m.name, new File([m.content], m.name, { type: m.contentType }));
  }
  await cf("PUT", `/workers/scripts/${script}`, form);

  step("Enabling workers.dev route");
  await cf(
    "POST",
    `/workers/scripts/${script}/subdomain`,
    { enabled: true, previews_enabled: false },
    { "Cloudflare-Workers-Script-Api-Date": "2025-08-01" },
  );

  const url = workersDevUrl(script, subdomain);
  step("Verifying deployment");
  console.info(`  ${JSON.stringify(await checkHealth(url, release.version))}`);

  console.info(`\nBackchannel is live: ${url}`);
  const code = newSecrets.SETUP_CODE;
  if (code !== undefined) {
    console.info(
      `Claim it by opening this one-time link and creating a passkey:\n\n  ${claimLink(url, code)}\n`,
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

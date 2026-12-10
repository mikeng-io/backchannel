// Pure helpers for scripts/setup.ts. No Node imports, so they are unit-tested in workerd.

export const DATABASE_NAME = "backchannel";
export const KV_TITLE = "backchannel-oauth";

type D1ListEntry = { uuid: string; name: string };

export function findDatabaseId(listJson: string, name: string): string | undefined {
  const entries = JSON.parse(listJson) as D1ListEntry[];
  return entries.find((e) => e.name === name)?.uuid;
}

export function configHasDatabaseId(config: string): boolean {
  return /"database_id"\s*:/.test(config);
}

// Edits the text rather than re-serialising, so comments and formatting in wrangler.jsonc survive.
export function withDatabaseId(config: string, name: string, id: string): string {
  const needle = `"database_name": "${name}"`;
  if (!config.includes(needle)) {
    throw new Error(`wrangler.jsonc has no D1 binding with ${needle}`);
  }
  return config.replace(needle, `${needle}, "database_id": "${id}"`);
}

type KvListEntry = { id: string; title: string };

export function findKvId(listJson: string, title: string): string | undefined {
  const entries = JSON.parse(listJson) as KvListEntry[];
  return entries.find((e) => e.title === title)?.id;
}

const KV_BINDING = `{ "binding": "OAUTH_KV" }`;

export function configHasKvId(config: string): boolean {
  return !config.includes(KV_BINDING);
}

export function withKvId(config: string, id: string): string {
  if (!config.includes(KV_BINDING)) {
    throw new Error(`wrangler.jsonc has no ${KV_BINDING} entry`);
  }
  return config.replace(KV_BINDING, `{ "binding": "OAUTH_KV", "id": "${id}" }`);
}

export function hasSecret(secretListJson: string, name: string): boolean {
  const secrets = JSON.parse(secretListJson) as { name: string }[];
  return secrets.some((s) => s.name === name);
}

export function parseWorkersDevUrl(deployOutput: string): string | undefined {
  return deployOutput.match(/https:\/\/[a-z0-9.-]+\.workers\.dev/)?.[0];
}

/** One-click claim: the code rides in the URL fragment, which is never sent to the server. */
export function claimLink(hubUrl: string, setupCode: string): string {
  return `${hubUrl}/setup#claim=${encodeURIComponent(setupCode)}`;
}

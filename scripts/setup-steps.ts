// Pure helpers for scripts/setup.ts. No Node imports, so they are unit-tested in workerd.

export const DATABASE_NAME = "backchannel";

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

export function hasSecret(secretListJson: string, name: string): boolean {
  const secrets = JSON.parse(secretListJson) as { name: string }[];
  return secrets.some((s) => s.name === name);
}

export function parseWorkersDevUrl(deployOutput: string): string | undefined {
  return deployOutput.match(/https:\/\/[a-z0-9.-]+\.workers\.dev/)?.[0];
}

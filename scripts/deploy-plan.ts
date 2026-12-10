// Pure planning for the API-only deployer (scripts/deploy.ts): no runtime imports, so it is
// unit-tested in workerd and bundled unchanged into the release's backchannel-deploy.mjs.

export const RELEASE_FORMAT = 1;

export type Release = {
  format: typeof RELEASE_FORMAT;
  version: string;
  worker: {
    defaultName: string;
    mainModule: string;
    compatibilityDate: string;
    compatibilityFlags: string[];
    observability: Record<string, unknown>;
    durableObjects: { binding: string; className: string }[];
    doMigrations: { tag: string; new_sqlite_classes?: string[] }[];
  };
  modules: { name: string; contentType: string; content: string }[];
  d1: { binding: string; migrations: { name: string; sql: string }[] };
  kv: { binding: string; suffix: string }[];
  /** Secrets generated once, on the first deploy (the setup code). */
  secrets: string[];
};

export function parseRelease(value: unknown): Release {
  const r = value as Partial<Release> | null;
  if (
    !r ||
    r.format !== RELEASE_FORMAT ||
    !r.worker ||
    !r.modules ||
    !r.d1 ||
    !r.kv ||
    !r.secrets
  ) {
    throw new Error(`not a Backchannel release (format ${RELEASE_FORMAT})`);
  }
  return r as Release;
}

/** Resource names derive from the Worker name, so one account can host several hubs. */
export const resourceNames = (script: string) => ({
  database: script,
  kvTitle: (suffix: string) => `${script}-${suffix}`,
});

// Same table wrangler uses, so button deploys (wrangler) and API deploys see the same history.
export const D1_MIGRATIONS_TABLE = `CREATE TABLE IF NOT EXISTS "d1_migrations"(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE,
  applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
);`;

export function pendingD1Migrations(
  all: Release["d1"]["migrations"],
  applied: readonly string[],
): Release["d1"]["migrations"] {
  const done = new Set(applied);
  return all.filter((m) => !done.has(m.name));
}

/** The migration and its bookkeeping row, sent as one query. */
export function migrationQuery(m: { name: string; sql: string }): string {
  const body = m.sql.trim().endsWith(";") ? m.sql.trim() : `${m.sql.trim()};`;
  return `${body}\nINSERT INTO "d1_migrations" (name) VALUES ('${m.name.replaceAll("'", "''")}');`;
}

type DoMigrationsPayload = {
  old_tag?: string;
  new_tag: string;
  steps: { new_sqlite_classes?: string[] }[];
};

/** Mirrors wrangler's getMigrationsToUpload: send only the steps after the deployed tag. */
export function doMigrationsPayload(
  migrations: Release["worker"]["doMigrations"],
  deployedTag: string | null,
): DoMigrationsPayload | undefined {
  const last = migrations.at(-1);
  if (!last) return undefined;
  const steps = (from: number) => migrations.slice(from).map(({ tag: _tag, ...rest }) => rest);
  if (deployedTag === null) return { new_tag: last.tag, steps: steps(0) };
  const index = migrations.findIndex((m) => m.tag === deployedTag);
  if (index === migrations.length - 1) return undefined;
  return { old_tag: deployedTag, new_tag: last.tag, steps: steps(index + 1) };
}

export function workerMetadata(
  release: Release,
  ids: { databaseId: string; kv: Record<string, string> },
  opts: {
    scriptExists: boolean;
    newSecrets: Record<string, string>;
    doMigrations: DoMigrationsPayload | undefined;
  },
) {
  const w = release.worker;
  return {
    main_module: w.mainModule,
    compatibility_date: w.compatibilityDate,
    compatibility_flags: w.compatibilityFlags,
    observability: w.observability,
    bindings: [
      { type: "d1", name: release.d1.binding, id: ids.databaseId },
      ...release.kv.map((k) => {
        const id = ids.kv[k.binding];
        if (id === undefined) throw new Error(`no KV namespace id for ${k.binding}`);
        return { type: "kv_namespace", name: k.binding, namespace_id: id };
      }),
      ...w.durableObjects.map((d) => ({
        type: "durable_object_namespace",
        name: d.binding,
        class_name: d.className,
      })),
      ...Object.entries(opts.newSecrets).map(([name, text]) => ({
        type: "secret_text",
        name,
        text,
      })),
    ],
    // Existing secrets (the setup code) survive a redeploy unless replaced above.
    ...(opts.scriptExists ? { keep_bindings: ["secret_text"] } : {}),
    ...(opts.doMigrations ? { migrations: opts.doMigrations } : {}),
  };
}

export function healthShowsVersion(health: unknown, version: string): boolean {
  return (
    typeof health === "object" &&
    health !== null &&
    (health as { status?: unknown }).status === "ok" &&
    (health as { version?: unknown }).version === version
  );
}

export const workersDevUrl = (script: string, subdomain: string) =>
  `https://${script}.${subdomain}.workers.dev`;

/** One-click claim: the code rides in the URL fragment, which is never sent to the server. */
export function claimLink(hubUrl: string, setupCode: string): string {
  return `${hubUrl}/setup#claim=${encodeURIComponent(setupCode)}`;
}

export function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

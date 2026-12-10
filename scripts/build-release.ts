// Builds dist/backchannel-release.json (Worker bundle, bindings, migrations) and
// dist/backchannel-deploy.mjs (the API-only deployer). Run in the dev container.

import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import pkg from "../package.json" with { type: "json" };
import { RELEASE_FORMAT, type Release } from "./deploy-plan.ts";

const OUT = "dist";
const BUNDLE = `${OUT}/worker`;

function run(cmd: string, args: string[]): void {
  const res = spawnSync(cmd, args, { stdio: "inherit" });
  if (res.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed`);
}

type WranglerConfig = {
  name: string;
  main: string;
  compatibility_date: string;
  compatibility_flags: string[];
  observability: Record<string, unknown>;
  d1_databases: { binding: string; migrations_dir: string }[];
  kv_namespaces: { binding: string }[];
  durable_objects: { bindings: { name: string; class_name: string }[] };
  migrations: { tag: string; new_sqlite_classes?: string[] }[];
};

mkdirSync(OUT, { recursive: true });
run("bun", ["scripts/build-ui.ts"]);
run("bunx", ["wrangler", "deploy", "--dry-run", "--outdir", BUNDLE]);
run("bun", [
  "build",
  "scripts/deploy.ts",
  "--target=node",
  "--outfile",
  `${OUT}/backchannel-deploy.mjs`,
]);

// wrangler.jsonc has no comments, so plain JSON parsing is enough; fail loudly if that changes.
const config = JSON.parse(readFileSync("wrangler.jsonc", "utf8")) as WranglerConfig;
const d1 = config.d1_databases[0];
if (!d1 || config.d1_databases.length !== 1) throw new Error("expected exactly one D1 binding");
const mainModule = "index.js";

const release: Release = {
  format: RELEASE_FORMAT,
  version: pkg.version,
  worker: {
    defaultName: config.name,
    mainModule,
    compatibilityDate: config.compatibility_date,
    compatibilityFlags: config.compatibility_flags,
    observability: config.observability,
    durableObjects: config.durable_objects.bindings.map((b) => ({
      binding: b.name,
      className: b.class_name,
    })),
    doMigrations: config.migrations,
  },
  modules: [
    {
      name: mainModule,
      contentType: "application/javascript+module",
      content: readFileSync(`${BUNDLE}/${mainModule}`, "utf8"),
    },
  ],
  d1: {
    binding: d1.binding,
    migrations: readdirSync(d1.migrations_dir)
      .filter((f) => f.endsWith(".sql"))
      .sort()
      .map((name) => ({ name, sql: readFileSync(`${d1.migrations_dir}/${name}`, "utf8") })),
  },
  // OAUTH_KV → "<worker>-oauth", matching the namespace earlier setups created.
  kv: config.kv_namespaces.map((k) => ({
    binding: k.binding,
    suffix: k.binding.toLowerCase().replace(/_kv$/, "").replaceAll("_", "-"),
  })),
  secrets: ["SETUP_CODE"],
};

writeFileSync(`${OUT}/backchannel-release.json`, JSON.stringify(release));
console.info(
  `Wrote ${OUT}/backchannel-release.json (${release.version}) and ${OUT}/backchannel-deploy.mjs`,
);

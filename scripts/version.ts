// Release versioning (docs/conventions.md → Releases): every merge to main is a patch release;
// minor and major happen only through a manual workflow run. Git tags are the source of truth.
//
//   bun scripts/version.ts [patch|minor|major]   prints the next version, e.g. 0.1.3

import { spawnSync } from "node:child_process";
import { type Bump, latestVersion, nextVersion } from "./version-plan.ts";

const bump = (process.argv[2] ?? "patch") as Bump;
if (!["patch", "minor", "major"].includes(bump)) throw new Error(`unknown bump "${bump}"`);

const tags = spawnSync("git", ["tag", "--list", "v*"], { encoding: "utf8" });
if (tags.status !== 0) throw new Error(`git tag failed: ${tags.stderr}`);

console.info(nextVersion(latestVersion(tags.stdout.split("\n")), bump));

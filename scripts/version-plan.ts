export type Bump = "patch" | "minor" | "major";
type Version = [number, number, number];

const TAG = /^v(\d+)\.(\d+)\.(\d+)$/;

/** Highest vX.Y.Z tag; pre-release or malformed tags are ignored. No tags means 0.0.0. */
export function latestVersion(tags: readonly string[]): Version {
  let best: Version = [0, 0, 0];
  for (const tag of tags) {
    const m = TAG.exec(tag.trim());
    if (!m) continue;
    const v: Version = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (
      v[0] > best[0] ||
      (v[0] === best[0] && (v[1] > best[1] || (v[1] === best[1] && v[2] > best[2])))
    ) {
      best = v;
    }
  }
  return best;
}

export function nextVersion([major, minor, patch]: Version, bump: Bump): string {
  if (bump === "major") return `${major + 1}.0.0`;
  if (bump === "minor") return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

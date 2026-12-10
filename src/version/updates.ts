import pkg from "../../package.json" with { type: "json" };
import { logEvent } from "../observability/log.ts";

const REPO = "https://github.com/mikeng-io/backchannel";
export const UPGRADE_GUIDE = `${REPO}/blob/main/INSTALL.md#upgrading`;
const CHECK_TTL_SECONDS = 6 * 3600;
const CACHE_KEY = "https://backchannel.internal/latest-release";

export type UpdateStatus = {
  version: string;
  latest: string | null;
  updateAvailable: boolean | null;
  releaseUrl: string | null;
  upgradeGuide: string;
};

type Version = [number, number, number];

export function parseVersion(text: string): Version | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(text.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function isNewer(candidate: Version, current: Version): boolean {
  for (let i = 0; i < 3; i++) {
    const a = candidate[i] ?? 0;
    const b = current[i] ?? 0;
    if (a !== b) return a > b;
  }
  return false;
}

/** The tag GitHub's "latest release" link redirects to, e.g. .../releases/tag/v0.0.5 → "0.0.5". */
export function tagFromRedirect(location: string | null): string | null {
  const tag = location?.match(/\/releases\/tag\/v(\d+\.\d+\.\d+)$/)?.[1];
  return tag ?? null;
}

export function updateStatus(current: string, latest: string | null): UpdateStatus {
  const cur = parseVersion(current);
  const lat = latest === null ? null : parseVersion(latest);
  return {
    version: current,
    latest,
    // Unknown for development builds (0.0.0-dev) or when the check failed.
    updateAvailable: cur && lat ? isNewer(lat, cur) : null,
    releaseUrl: latest === null ? null : `${REPO}/releases/tag/v${latest}`,
    upgradeGuide: UPGRADE_GUIDE,
  };
}

/**
 * Asks GitHub which release is latest by following no redirect: the web URL answers with a 302 to
 * the tag, which needs no API token and avoids API rate limits. Cached per colo for 6 hours; a
 * failed check yields null and is logged, never thrown.
 */
export async function latestRelease(fetcher: typeof fetch = fetch): Promise<string | null> {
  const cache = await caches.open("backchannel");
  const cached = await cache.match(CACHE_KEY);
  if (cached) return (await cached.text()) || null;

  let latest: string | null = null;
  try {
    const res = await fetcher(`${REPO}/releases/latest`, { method: "HEAD", redirect: "manual" });
    latest = tagFromRedirect(res.headers.get("location"));
    if (latest === null) logEvent("warn", "update.check_failed", { status: res.status });
  } catch {
    logEvent("warn", "update.check_failed", { status: 0 });
  }
  await cache.put(
    CACHE_KEY,
    new Response(latest ?? "", { headers: { "cache-control": `max-age=${CHECK_TTL_SECONDS}` } }),
  );
  return latest;
}

export async function hubUpdateStatus(fetcher?: typeof fetch): Promise<UpdateStatus> {
  return updateStatus(pkg.version, await latestRelease(fetcher));
}

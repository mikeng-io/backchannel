import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  isNewer,
  latestRelease,
  parseVersion,
  tagFromRedirect,
  UPGRADE_GUIDE,
  updateStatus,
} from "../src/version/updates.ts";
import { claimHub, mcpCall, pairBot } from "./support/hub.ts";

describe("update awareness", () => {
  it("compares versions numerically", () => {
    expect(isNewer([0, 0, 10], [0, 0, 9])).toBe(true);
    expect(isNewer([0, 1, 0], [0, 0, 99])).toBe(true);
    expect(isNewer([0, 0, 4], [0, 0, 4])).toBe(false);
    expect(parseVersion("0.0.0-dev")).toBeNull();
  });

  it("reads the tag from GitHub's latest-release redirect", () => {
    expect(tagFromRedirect("https://github.com/o/r/releases/tag/v0.0.5")).toBe("0.0.5");
    expect(tagFromRedirect("https://github.com/o/r/releases")).toBeNull();
    expect(tagFromRedirect(null)).toBeNull();
  });

  it("reports an available update with where to read how to upgrade", () => {
    expect(updateStatus("0.0.4", "0.0.5")).toEqual({
      version: "0.0.4",
      latest: "0.0.5",
      updateAvailable: true,
      releaseUrl: "https://github.com/mikeng-io/backchannel/releases/tag/v0.0.5",
      upgradeGuide: UPGRADE_GUIDE,
    });
    expect(updateStatus("0.0.5", "0.0.5").updateAvailable).toBe(false);
    expect(updateStatus("0.0.0-dev", "0.0.5").updateAvailable).toBeNull();
    expect(updateStatus("0.0.4", null)).toMatchObject({ latest: null, updateAvailable: null });
  });

  it("treats a failed check as unknown instead of throwing", async () => {
    const failing = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    await caches
      .open("backchannel")
      .then((c) => c.delete("https://backchannel.internal/latest-release"));

    expect(await latestRelease(failing)).toBeNull();
  });

  it("serves the version at /version and in whoami", async () => {
    await caches
      .open("backchannel")
      .then((c) => c.delete("https://backchannel.internal/latest-release"));
    const res = await exports.default.fetch("https://hub.test/version");
    expect(await res.json()).toMatchObject({ latest: "9.9.9", upgradeGuide: UPGRADE_GUIDE });

    const passkey = await claimHub();
    const token = await pairBot({
      passkey,
      clientName: "Muse",
      botHandle: "muse",
      kind: "vendor",
      scopes: ["read"],
    });
    const call = await mcpCall(token.access_token, "tools/call", { name: "whoami", arguments: {} });
    const body = (await call.json()) as { result: { content: { text: string }[] } };
    const whoami = JSON.parse(body.result.content[0]?.text ?? "{}");
    expect(whoami.hub).toMatchObject({ latest: "9.9.9" });
  });
});

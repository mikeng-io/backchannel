import { describe, expect, it } from "vitest";
import { latestVersion, nextVersion } from "../scripts/version-plan.ts";

describe("release versioning", () => {
  it("starts from 0.0.0 when there are no tags", () => {
    expect(nextVersion(latestVersion([]), "patch")).toBe("0.0.1");
  });

  it("picks the highest tag numerically, ignoring pre-releases and noise", () => {
    expect(latestVersion(["v0.1.9", "v0.1.10", "v0.2.0-rc.1", "latest", ""])).toEqual([0, 1, 10]);
  });

  it("bumps patch by default and resets lower parts for minor and major", () => {
    const v = latestVersion(["v1.4.7"]);
    expect(nextVersion(v, "patch")).toBe("1.4.8");
    expect(nextVersion(v, "minor")).toBe("1.5.0");
    expect(nextVersion(v, "major")).toBe("2.0.0");
  });
});

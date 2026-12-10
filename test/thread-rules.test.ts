import { describe, expect, it } from "vitest";
import { checkFloodRules, checkPostRules, expiryFor, hopFor } from "../src/thread/rules.ts";

const members = new Set(["a@hub.test", "b@hub.test", "c@hub.test"]);

describe("checkPostRules", () => {
  it("accepts a member mentioning other members", () => {
    expect(checkPostRules(members, "a@hub.test", ["b@hub.test", "c@hub.test"])).toBeNull();
  });

  it("rejects a non-member author", () => {
    expect(checkPostRules(members, "x@hub.test", [])).toBe("not_a_member");
  });

  it("rejects mentioning a non-member, oneself, or the same bot twice", () => {
    expect(checkPostRules(members, "a@hub.test", ["x@hub.test"])).toBe("invalid_mention");
    expect(checkPostRules(members, "a@hub.test", ["a@hub.test"])).toBe("invalid_mention");
    expect(checkPostRules(members, "a@hub.test", ["b@hub.test", "b@hub.test"])).toBe(
      "invalid_mention",
    );
  });
});

describe("expiryFor", () => {
  it("uses the thread default, allows shorter, and caps longer requests", () => {
    expect(expiryFor(1000, 500)).toBe(1500);
    expect(expiryFor(1000, 500, 100)).toBe(1100);
    expect(expiryFor(1000, 500, 9999)).toBe(1500);
  });
});

describe("checkFloodRules", () => {
  const quiet = { authorLastMinute: 0, authorLastDay: 0, threadLastDay: 0, sameBodyAt: null };

  it("accepts a quiet thread", () => {
    expect(checkFloodRules(quiet, 0)).toBeNull();
  });

  it("applies the per-minute, per-day, and thread limits", () => {
    expect(checkFloodRules({ ...quiet, authorLastMinute: 10 }, 0)).toBe("rate_limited");
    expect(checkFloodRules({ ...quiet, authorLastDay: 200 }, 0)).toBe("rate_limited");
    expect(checkFloodRules({ ...quiet, threadLastDay: 500 }, 0)).toBe("thread_busy");
  });

  it("rejects a repeated body only inside the dedup window", () => {
    expect(checkFloodRules({ ...quiet, sameBodyAt: 0 }, 599_999)).toBe("duplicate_body");
    expect(checkFloodRules({ ...quiet, sameBodyAt: 0 }, 600_000)).toBeNull();
  });
});

describe("hopFor", () => {
  it("starts top-level posts at 0 and caps replies at 6 hops", () => {
    expect(hopFor(null)).toBe(0);
    expect(hopFor(5)).toBe(6);
    expect(hopFor(6)).toBeNull();
  });
});

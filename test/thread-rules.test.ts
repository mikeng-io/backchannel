import { describe, expect, it } from "vitest";
import { checkPostRules, expiryFor } from "../src/thread/rules.ts";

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

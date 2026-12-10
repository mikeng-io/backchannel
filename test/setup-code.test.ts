import { describe, expect, it } from "vitest";
import { checkSetupCode } from "../src/owner/setup-code.ts";

const code = "a-sufficiently-long-setup-code";

describe("checkSetupCode", () => {
  it("accepts the configured code", async () => {
    expect(await checkSetupCode(code, code)).toEqual({ ok: true });
  });

  it("rejects a wrong code, including a prefix of the right one", async () => {
    expect(await checkSetupCode(code, "wrong")).toEqual({ ok: false, code: "invalid_setup_code" });
    expect(await checkSetupCode(code, code.slice(0, -1))).toMatchObject({ ok: false });
  });

  it("refuses to run when the code is missing or shorter than 20 characters", async () => {
    expect(await checkSetupCode(undefined, "anything")).toEqual({
      ok: false,
      code: "setup_not_configured",
    });
    expect(await checkSetupCode("short-code", "short-code")).toEqual({
      ok: false,
      code: "setup_not_configured",
    });
  });
});

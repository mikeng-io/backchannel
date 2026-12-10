import { afterEach, describe, expect, it, vi } from "vitest";
import { claimHub, mcpCall, pairBot, postJson, SETUP_CODE } from "./support/hub.ts";

type Logged = Record<string, unknown>;

function captureLogs() {
  const lines: Logged[] = [];
  for (const level of ["info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((line: unknown) => {
      if (typeof line === "string" && line.startsWith("{")) lines.push(JSON.parse(line) as Logged);
    });
  }
  return lines;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("structured logs", () => {
  it("logs a rejected setup code by error code, never the code itself", async () => {
    const logs = captureLogs();
    await postJson("/setup/options", { setupCode: "wrong-code-wrong-code-1" });

    expect(logs).toContainEqual({
      evt: "setup.rejected",
      code: "invalid_setup_code",
      path: "/setup/options",
    });
    expect(JSON.stringify(logs)).not.toContain("wrong-code-wrong-code-1");
  });

  it("logs claims, pairings and each MCP tool call without secrets", async () => {
    const logs = captureLogs();
    const passkey = await claimHub();
    const token = await pairBot({
      passkey,
      clientName: "Muse",
      botHandle: "muse",
      kind: "vendor",
      scopes: ["read", "post"],
    });
    await mcpCall(token.access_token, "tools/call", { name: "whoami", arguments: {} });
    await mcpCall(token.access_token, "tools/call", {
      name: "create_thread",
      arguments: { title: "x", members: [] },
    });

    expect(logs).toContainEqual({ evt: "owner.claimed", reset: false });
    expect(logs).toContainEqual({
      evt: "bot.paired",
      bot: "muse@hub.test",
      kind: "vendor",
      scopes: ["read", "post"],
    });
    expect(logs).toContainEqual(
      expect.objectContaining({
        evt: "mcp.tool",
        tool: "whoami",
        bot: "muse@hub.test",
        ok: true,
        code: null,
      }),
    );
    expect(logs).toContainEqual(
      expect.objectContaining({
        evt: "mcp.tool",
        tool: "create_thread",
        ok: false,
        code: "missing_scope",
      }),
    );

    const serialized = JSON.stringify(logs);
    expect(serialized).not.toContain(token.access_token);
    expect(serialized).not.toContain(SETUP_CODE);
  });
});

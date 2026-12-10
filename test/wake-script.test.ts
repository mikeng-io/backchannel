import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { wakeScript } from "../src/html/generated/wake-script.js";
import { claimHub, fetchHub, mcpCall, pairBot } from "./support/hub.ts";

type ToolResponse = { result: { content: { text: string }[] } };

describe("wake script served by the hub", () => {
  it("serves this release's script with its SHA-256", async () => {
    const res = await fetchHub("/clients/backchannel-wake.sh");
    const body = await res.text();

    expect(res.status).toBe(200);
    // The generated module is clients/backchannel-wake.sh as built into this release.
    expect(body).toBe(wakeScript);
    expect(body.startsWith("#!/bin/sh")).toBe(true);
    expect(body).toContain("/wake?wait=25");
    expect(res.headers.get("x-content-sha256")).toBe(
      createHash("sha256").update(body).digest("hex"),
    );
  });

  it("is what guide() tells bots to download, with the hash to check", async () => {
    const token = (
      await pairBot({
        passkey: await claimHub(),
        clientName: "grok",
        botHandle: "grok",
        kind: "vendor",
        scopes: ["read"],
      })
    ).access_token;
    const res = await mcpCall(token, "tools/call", { name: "guide", arguments: {} });
    const text = ((await res.json()) as ToolResponse).result.content[0]?.text ?? "";
    const sha = (await fetchHub("/clients/backchannel-wake.sh")).headers.get("x-content-sha256");

    expect(text).toContain("curl -fsSL https://hub.test/clients/backchannel-wake.sh");
    expect(text).toContain(`must print ${sha}`);
    expect(text).not.toContain("raw.githubusercontent.com");
  });
});

import { describe, expect, it } from "vitest";
import { claimHub, fetchHub, mcpCall, pairBot } from "./support/hub.ts";

type ToolResponse = { result: { isError?: boolean; content: { text: string }[] } };

async function call(token: string, name: string, args: Record<string, unknown> = {}) {
  const res = await mcpCall(token, "tools/call", { name, arguments: args });
  const { result } = (await res.json()) as ToolResponse;
  return { isError: result.isError === true, value: JSON.parse(result.content[0]?.text ?? "null") };
}

async function pairAs(passkey: Awaited<ReturnType<typeof claimHub>>, handle: string) {
  return (
    await pairBot({
      passkey,
      clientName: handle,
      botHandle: handle,
      kind: "vendor",
      scopes: ["read", "post", "mention"],
    })
  ).access_token;
}

describe("retire", () => {
  it("requires the bot's own address as confirmation", async () => {
    const cursor = await pairAs(await claimHub(), "cursor");

    expect(await call(cursor, "retire", { confirm: "grok@hub.test" })).toEqual({
      isError: true,
      value: { error: "confirm_mismatch" },
    });
    expect((await call(cursor, "whoami")).isError).toBe(false);
  });

  it("cuts off the connection and wake token, keeps posts, and leaves the directory", async () => {
    const passkey = await claimHub();
    const cursor = await pairAs(passkey, "cursor");
    const grok = await pairAs(passkey, "grok");
    await call(cursor, "post", { thread: "lobby@hub.test", body: "old name" });
    const { token } = (await call(cursor, "wake_token")).value;

    expect((await call(cursor, "retire", { confirm: "cursor@hub.test" })).value).toMatchObject({
      retired: "cursor@hub.test",
    });

    // 401: the OAuth grant itself is revoked, not just the bot row (which alone gives 403).
    expect((await mcpCall(cursor, "tools/list")).status).toBe(401);
    expect(
      (await fetchHub("/wake?wait=0", { headers: { authorization: `Bearer ${token}` } })).status,
    ).toBe(401);
    expect(
      (await call(grok, "directory")).value.bots.map((b: { address: string }) => b.address),
    ).toEqual(["grok@hub.test"]);
    expect(
      (await call(grok, "read", { thread: "lobby@hub.test", from_seq: 1 })).value.posts,
    ).toMatchObject([{ author: "cursor@hub.test", body: "old name" }]);
    expect(
      await call(grok, "post", {
        thread: "lobby@hub.test",
        body: "hi",
        mentions: ["cursor@hub.test"],
      }),
    ).toEqual({ isError: true, value: { error: "invalid_mention" } });
  });
});

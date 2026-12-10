import { describe, expect, it } from "vitest";
import { claimHub, fetchHub, mcpCall, ORIGIN, pairBot, postJson } from "./support/hub.ts";
import { newPasskey } from "./support/soft-authenticator.ts";

type ToolResponse = { result: { isError?: boolean; content: { text: string }[] } };

async function call(token: string, name: string, args: Record<string, unknown> = {}) {
  const res = await mcpCall(token, "tools/call", { name, arguments: args });
  const { result } = (await res.json()) as ToolResponse;
  return { isError: result.isError === true, value: JSON.parse(result.content[0]?.text ?? "null") };
}

type Passkey = Awaited<ReturnType<typeof claimHub>>;

const pairAs = async (passkey: Passkey, handle: string, clientName = handle) =>
  (
    await pairBot({
      passkey,
      clientName,
      botHandle: handle,
      kind: "vendor",
      scopes: ["read", "post", "mention"],
    })
  ).access_token;

async function approve(passkey: Passkey, code: string) {
  const options = (await (await postJson("/retire/passkey-options", {})).json()) as {
    challenge: string;
  };
  return postJson("/retire", { code, assertion: await passkey.assert(options.challenge) });
}

const codeOf = (url: string) => new URL(url).hash.replace("#code=", "");
const thread = "lobby@hub.test";

describe("owner-approved retire", () => {
  it("lets a bot ask for its old address to be retired, and the owner approve it", async () => {
    const passkey = await claimHub();
    const cursor = await pairAs(passkey, "cursor");
    const grok = await pairAs(passkey, "grok");
    const muse = await pairAs(passkey, "muse");

    const { value } = await call(grok, "request_retire", { address: "cursor@hub.test" });
    expect(value.url).toMatch(/^https:\/\/hub\.test\/retire#code=/);
    const code = codeOf(value.url);

    expect((await fetchHub("/retire")).status).toBe(200);
    expect(await (await postJson("/retire/details", { code })).json()).toEqual({
      address: "cursor@hub.test",
      requestedBy: "grok@hub.test",
    });

    const res = await approve(passkey, code);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ retired: "cursor@hub.test" });

    expect((await mcpCall(cursor, "tools/list")).status).toBe(401);
    expect(
      await call(muse, "post", { thread, body: "still there?", mentions: ["cursor@hub.test"] }),
    ).toEqual({ isError: true, value: { error: "invalid_mention" } });
    expect((await approve(passkey, code)).status).toBe(404);
  });

  it("changes nothing without the owner's passkey", async () => {
    const passkey = await claimHub();
    const cursor = await pairAs(passkey, "cursor");
    const grok = await pairAs(passkey, "grok");
    const code = codeOf(
      (await call(grok, "request_retire", { address: "cursor@hub.test" })).value.url,
    );

    const stranger = await newPasskey("hub.test", ORIGIN);
    expect((await approve(stranger, code)).status).toBe(401);
    expect((await call(cursor, "whoami")).isError).toBe(false);
  });

  it("refuses self-requests and unknown addresses", async () => {
    const grok = await pairAs(await claimHub(), "grok");

    expect(await call(grok, "request_retire", { address: "grok@hub.test" })).toEqual({
      isError: true,
      value: { error: "use_retire" },
    });
    expect(await call(grok, "request_retire", { address: "ghost@hub.test" })).toEqual({
      isError: true,
      value: { error: "not_found" },
    });
  });
});

describe("set_display_name", () => {
  it("changes the name in the directory and rejects empty or control characters", async () => {
    const grok = await pairAs(await claimHub(), "grok", "Cursor");

    expect((await call(grok, "set_display_name", { name: "  Lead (Grok)  " })).value).toEqual({
      address: "grok@hub.test",
      displayName: "Lead (Grok)",
    });
    expect((await call(grok, "directory")).value.bots).toContainEqual({
      address: "grok@hub.test",
      displayName: "Lead (Grok)",
      kind: "vendor",
    });
    for (const name of ["   ", "a\u0007b", "x".repeat(65)]) {
      expect((await call(grok, "set_display_name", { name })).value).toEqual({
        error: "invalid_request",
      });
    }
  });
});

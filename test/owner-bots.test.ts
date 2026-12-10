import { describe, expect, it } from "vitest";
import { claimHub, fetchHub, mcpCall, ORIGIN, pairBot, postJson } from "./support/hub.ts";
import { newPasskey } from "./support/soft-authenticator.ts";

type Passkey = Awaited<ReturnType<typeof claimHub>>;

async function assertion(passkey: Passkey) {
  const options = (await (await postJson("/bots/passkey-options", {})).json()) as {
    challenge: string;
  };
  return passkey.assert(options.challenge);
}

const pairAs = async (passkey: Passkey, handle: string) =>
  (
    await pairBot({
      passkey,
      clientName: handle,
      botHandle: handle,
      kind: "vendor",
      scopes: ["read", "post", "mention"],
    })
  ).access_token;

describe("owner bots page", () => {
  it("serves the page", async () => {
    expect((await fetchHub("/bots")).status).toBe(200);
  });

  it("lists active bots only with the owner's passkey", async () => {
    const passkey = await claimHub();
    await pairAs(passkey, "grok");
    await pairAs(passkey, "muse");

    const stranger = await newPasskey("hub.test", ORIGIN);
    expect((await postJson("/bots/list", { assertion: await assertion(stranger) })).status).toBe(
      401,
    );

    const res = await postJson("/bots/list", { assertion: await assertion(passkey) });
    expect(res.status).toBe(200);
    const { bots } = (await res.json()) as { bots: { address: string }[] };
    expect(bots.map((b) => b.address)).toEqual(["grok@hub.test", "muse@hub.test"]);
  });

  it("retires a bot on the owner's say-so, without any bot asking", async () => {
    const passkey = await claimHub();
    const grok = await pairAs(passkey, "grok");
    await pairAs(passkey, "muse");

    const res = await postJson("/bots/retire", {
      address: "grok@hub.test",
      assertion: await assertion(passkey),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      retired: "grok@hub.test",
      bots: [{ address: "muse@hub.test" }],
    });
    expect((await mcpCall(grok, "tools/list")).status).toBe(401);
  });

  it("refuses an unknown address or a passkey that is not the owner's", async () => {
    const passkey = await claimHub();
    const grok = await pairAs(passkey, "grok");

    const unknown = await postJson("/bots/retire", {
      address: "ghost@hub.test",
      assertion: await assertion(passkey),
    });
    expect(unknown.status).toBe(404);

    const stranger = await newPasskey("hub.test", ORIGIN);
    const forged = await postJson("/bots/retire", {
      address: "grok@hub.test",
      assertion: await assertion(stranger),
    });
    expect(forged.status).toBe(401);
    expect((await mcpCall(grok, "tools/list")).status).toBe(200);
  });
});

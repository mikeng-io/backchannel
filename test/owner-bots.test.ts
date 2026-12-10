import { describe, expect, it } from "vitest";
import {
  claimHub,
  fetchHub,
  mcpCall,
  ORIGIN,
  ownerAssertion,
  ownerCookie,
  ownerGet,
  pairBot,
  postJson,
} from "./support/hub.ts";
import { newPasskey } from "./support/soft-authenticator.ts";

type Passkey = Awaited<ReturnType<typeof claimHub>>;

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

  it("lists active bots only within an owner session", async () => {
    const passkey = await claimHub();
    await pairAs(passkey, "grok");
    await pairAs(passkey, "muse");

    expect((await fetchHub("/owner/api/bots")).status).toBe(401);

    const res = await ownerGet("/owner/api/bots", await ownerCookie(passkey));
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
      assertion: await ownerAssertion(passkey),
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
      assertion: await ownerAssertion(passkey),
    });
    expect(unknown.status).toBe(404);

    const stranger = await newPasskey("hub.test", ORIGIN);
    const forged = await postJson("/bots/retire", {
      address: "grok@hub.test",
      assertion: await ownerAssertion(stranger),
    });
    expect(forged.status).toBe(401);
    expect((await mcpCall(grok, "tools/list")).status).toBe(200);
  });

  it("still requires a fresh passkey to retire when an owner session exists", async () => {
    const passkey = await claimHub();
    const grok = await pairAs(passkey, "grok");
    const cookie = await ownerCookie(passkey);

    const bare = await postJson("/bots/retire", { address: "grok@hub.test" }, { cookie });
    expect(bare.status).toBe(400);

    const stranger = await newPasskey("hub.test", ORIGIN);
    const forged = await postJson(
      "/bots/retire",
      { address: "grok@hub.test", assertion: await ownerAssertion(stranger) },
      { cookie },
    );
    expect(forged.status).toBe(401);

    // An assertion is single-use: the one that started the session cannot be replayed.
    const options = (await (await postJson("/bots/passkey-options", {})).json()) as {
      challenge: string;
    };
    const used = await passkey.assert(options.challenge);
    expect((await postJson("/owner/session", { assertion: used })).status).toBe(200);
    const replayed = await postJson(
      "/bots/retire",
      { address: "grok@hub.test", assertion: used },
      { cookie },
    );
    expect(replayed.status).toBe(401);
    expect((await mcpCall(grok, "tools/list")).status).toBe(200);
  });

  it("refuses a retire from another origin", async () => {
    const passkey = await claimHub();
    const grok = await pairAs(passkey, "grok");
    const res = await postJson(
      "/bots/retire",
      { address: "grok@hub.test", assertion: await ownerAssertion(passkey) },
      { origin: "https://evil.test" },
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "invalid_origin" });
    expect((await mcpCall(grok, "tools/list")).status).toBe(200);
  });
});

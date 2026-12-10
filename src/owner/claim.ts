import {
  generateRegistrationOptions,
  type PublicKeyCredentialCreationOptionsJSON,
  type RegistrationResponseJSON,
  type VerifiedRegistrationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";

const CHALLENGE_TTL_MS = 5 * 60_000;

export type RelyingParty = { id: string; origin: string };

/** The hub's own origin is the WebAuthn relying party; one deployment serves one hostname. */
export function relyingParty(requestUrl: string): RelyingParty {
  const url = new URL(requestUrl);
  return { id: url.hostname, origin: url.origin };
}

export type SetupGate = { open: true; reset: boolean } | { open: false };

export type ClaimResult =
  | { ok: true }
  | { ok: false; code: "invalid_registration" | "already_claimed" };

export async function setupGate(
  db: D1Database,
  resetOwner: string | undefined,
): Promise<SetupGate> {
  const claimed = (await db.prepare("SELECT 1 FROM owner").first()) !== null;
  if (!claimed) return { open: true, reset: false };
  return resetOwner === "1" ? { open: true, reset: true } : { open: false };
}

export async function issueRegistrationOptions(
  db: D1Database,
  rp: RelyingParty,
  now: number,
): Promise<PublicKeyCredentialCreationOptionsJSON> {
  const options = await generateRegistrationOptions({
    rpName: "Backchannel",
    rpID: rp.id,
    userName: "owner",
    attestationType: "none",
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
  await db.batch([
    db.prepare("DELETE FROM webauthn_challenges WHERE expires_at <= ?").bind(now),
    db
      .prepare(
        "INSERT INTO webauthn_challenges (challenge, purpose, expires_at) VALUES (?, 'setup', ?)",
      )
      .bind(options.challenge, now + CHALLENGE_TTL_MS),
  ]);
  return options;
}

export async function completeClaim(
  db: D1Database,
  rp: RelyingParty,
  response: RegistrationResponseJSON,
  reset: boolean,
  now: number,
): Promise<ClaimResult> {
  // Deleting the row is what makes a challenge single-use, even if verification fails later.
  const consumeChallenge = async (challenge: string) =>
    (await db
      .prepare(
        "DELETE FROM webauthn_challenges WHERE challenge = ? AND purpose = 'setup' AND expires_at > ? RETURNING challenge",
      )
      .bind(challenge, now)
      .first()) !== null;

  let verification: VerifiedRegistrationResponse;
  try {
    verification = await verifyRegistrationResponse({
      response,
      expectedChallenge: consumeChallenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.id,
      requireUserVerification: true,
    });
  } catch {
    // The library signals every rejected response (bad challenge, origin, signature, encoding) by throwing.
    return { ok: false, code: "invalid_registration" };
  }
  if (!verification.verified) return { ok: false, code: "invalid_registration" };

  const { credential } = verification.registrationInfo;
  const writes = [
    ...(reset ? [db.prepare("DELETE FROM owner")] : []), // cascades to passkeys
    db.prepare("INSERT INTO owner (id, created_at) VALUES (1, ?)").bind(now),
    db
      .prepare(
        "INSERT INTO passkeys (id, owner_id, public_key, counter, transports, created_at) VALUES (?, 1, ?, ?, ?, ?)",
      )
      .bind(
        credential.id,
        credential.publicKey,
        credential.counter,
        JSON.stringify(credential.transports ?? []),
        now,
      ),
  ];
  try {
    await db.batch(writes);
  } catch (err) {
    // Two first claims racing past setupGate: the owner CHECK/PK lets exactly one win.
    if (err instanceof Error && err.message.includes("UNIQUE constraint failed: owner.id")) {
      return { ok: false, code: "already_claimed" };
    }
    throw err;
  }
  return { ok: true };
}

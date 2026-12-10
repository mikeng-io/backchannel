import {
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  generateAuthenticationOptions,
  type PublicKeyCredentialRequestOptionsJSON,
  type VerifiedAuthenticationResponse,
  verifyAuthenticationResponse,
} from "@simplewebauthn/server";
import type { RelyingParty } from "./claim.ts";

const CHALLENGE_TTL_MS = 5 * 60_000;

type PasskeyRow = { id: string; public_key: ArrayBuffer; counter: number; transports: string };

/** Options for the owner to prove presence with a registered passkey (owner approvals). */
export async function issueApprovalOptions(
  db: D1Database,
  rp: RelyingParty,
  now: number,
): Promise<PublicKeyCredentialRequestOptionsJSON> {
  const keys = await db.prepare("SELECT id, transports FROM passkeys").all<PasskeyRow>();
  const options = await generateAuthenticationOptions({
    rpID: rp.id,
    userVerification: "required",
    allowCredentials: keys.results.map((k) => ({
      id: k.id,
      transports: JSON.parse(k.transports) as AuthenticatorTransport[],
    })),
  });
  await db.batch([
    db.prepare("DELETE FROM webauthn_challenges WHERE expires_at <= ?").bind(now),
    db
      .prepare(
        "INSERT INTO webauthn_challenges (challenge, purpose, expires_at) VALUES (?, 'approve', ?)",
      )
      .bind(options.challenge, now + CHALLENGE_TTL_MS),
  ]);
  return options;
}

/** True only for a fresh, single-use assertion from one of the owner's passkeys. */
export async function verifyOwnerApproval(
  db: D1Database,
  rp: RelyingParty,
  response: AuthenticationResponseJSON,
  now: number,
): Promise<boolean> {
  const key = await db
    .prepare("SELECT id, public_key, counter, transports FROM passkeys WHERE id = ?")
    .bind(response.id)
    .first<PasskeyRow>();
  if (!key) return false;

  const consumeChallenge = async (challenge: string) =>
    (await db
      .prepare(
        "DELETE FROM webauthn_challenges WHERE challenge = ? AND purpose = 'approve' AND expires_at > ? RETURNING challenge",
      )
      .bind(challenge, now)
      .first()) !== null;

  let verification: VerifiedAuthenticationResponse;
  try {
    verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: consumeChallenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.id,
      requireUserVerification: true,
      credential: {
        id: key.id,
        publicKey: new Uint8Array(key.public_key),
        counter: key.counter,
        transports: JSON.parse(key.transports) as AuthenticatorTransport[],
      },
    });
  } catch {
    // The library signals every rejected assertion (challenge, origin, signature, counter) by throwing.
    return false;
  }
  if (!verification.verified) return false;

  await db
    .prepare("UPDATE passkeys SET counter = ? WHERE id = ?")
    .bind(verification.authenticationInfo.newCounter, key.id)
    .run();
  return true;
}

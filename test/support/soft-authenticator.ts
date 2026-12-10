// A minimal software authenticator producing real WebAuthn registration responses ("none"
// attestation, ES256), so tests exercise simplewebauthn's actual verification instead of a mock.

type Cbor = number | string | Uint8Array | Cbor[] | Map<Cbor, Cbor>;

function head(major: number, length: number): number[] {
  if (length < 24) return [(major << 5) | length];
  if (length < 0x100) return [(major << 5) | 24, length];
  if (length < 0x10000) return [(major << 5) | 25, length >> 8, length & 0xff];
  throw new Error("CBOR item too large for this encoder");
}

function cbor(value: Cbor): number[] {
  if (typeof value === "number") return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === "string") {
    const bytes = new TextEncoder().encode(value);
    return [...head(3, bytes.length), ...bytes];
  }
  if (value instanceof Uint8Array) return [...head(2, value.length), ...value];
  if (Array.isArray(value)) return [...head(4, value.length), ...value.flatMap(cbor)];
  return [...head(5, value.size), ...[...value].flatMap(([k, v]) => [...cbor(k), ...cbor(v)])];
}

export function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

function fromBase64url(text: string): Uint8Array {
  const b64 = text.replaceAll("-", "+").replaceAll("_", "/");
  return Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
}

export async function createRegistration(input: {
  challenge: string;
  rpId: string;
  origin: string;
}) {
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  if (!("publicKey" in keys)) throw new Error("expected an ECDSA key pair");
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  if (jwk instanceof ArrayBuffer || jwk.x === undefined || jwk.y === undefined) {
    throw new Error("exported JWK lacks x/y");
  }

  // COSE_Key: kty=EC2(2), alg=ES256(-7), crv=P-256(1), x, y
  const coseKey = new Map<Cbor, Cbor>([
    [1, 2],
    [3, -7],
    [-1, 1],
    [-2, fromBase64url(jwk.x)],
    [-3, fromBase64url(jwk.y)],
  ]);
  const credentialId = crypto.getRandomValues(new Uint8Array(16));
  const rpIdHash = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input.rpId)),
  );
  const flags = 0x01 | 0x04 | 0x40; // user present, user verified, attested credential data
  const authData = new Uint8Array([
    ...rpIdHash,
    flags,
    0,
    0,
    0,
    0, // sign count
    ...new Uint8Array(16), // AAGUID
    credentialId.length >> 8,
    credentialId.length & 0xff,
    ...credentialId,
    ...cbor(coseKey),
  ]);
  const attestationObject = new Uint8Array(
    cbor(
      new Map<Cbor, Cbor>([
        ["fmt", "none"],
        ["attStmt", new Map()],
        ["authData", authData],
      ]),
    ),
  );
  const clientDataJSON = new TextEncoder().encode(
    JSON.stringify({
      type: "webauthn.create",
      challenge: input.challenge,
      origin: input.origin,
      crossOrigin: false,
    }),
  );

  return {
    id: base64url(credentialId),
    rawId: base64url(credentialId),
    type: "public-key" as const,
    response: {
      clientDataJSON: base64url(clientDataJSON),
      attestationObject: base64url(attestationObject),
      transports: ["internal"],
    },
    clientExtensionResults: {},
  };
}

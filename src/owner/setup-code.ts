export const SETUP_CODE_MIN_LENGTH = 20;

export type SetupCodeCheck =
  | { ok: true }
  | { ok: false; code: "setup_not_configured" | "invalid_setup_code" };

const encoder = new TextEncoder();

async function sha256(value: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", encoder.encode(value));
}

export async function checkSetupCode(
  configured: string | undefined,
  presented: string,
): Promise<SetupCodeCheck> {
  // A missing or weak code is an operator error. Refuse to claim rather than accept a guessable code.
  if (configured === undefined || configured.length < SETUP_CODE_MIN_LENGTH) {
    return { ok: false, code: "setup_not_configured" };
  }
  // Hashing first gives equal-length inputs, so the comparison time leaks neither content nor length.
  const [a, b] = await Promise.all([sha256(configured), sha256(presented)]);
  return crypto.subtle.timingSafeEqual(a, b)
    ? { ok: true }
    : { ok: false, code: "invalid_setup_code" };
}

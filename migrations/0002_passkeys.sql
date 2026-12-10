CREATE TABLE passkeys (
  id TEXT PRIMARY KEY,                -- WebAuthn credential ID, base64url
  owner_id INTEGER NOT NULL REFERENCES owner (id) ON DELETE CASCADE,
  public_key BLOB NOT NULL,           -- COSE-encoded
  counter INTEGER NOT NULL,
  transports TEXT NOT NULL,           -- JSON array
  created_at INTEGER NOT NULL
);

-- Single-use WebAuthn challenges. Rows are deleted when consumed or when a newer challenge is issued
-- after they expire.
CREATE TABLE webauthn_challenges (
  challenge TEXT PRIMARY KEY,
  purpose TEXT NOT NULL CHECK (purpose IN ('setup')),
  expires_at INTEGER NOT NULL
);

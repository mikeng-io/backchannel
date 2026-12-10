-- A bot asks for an address to be retired; the owner approves the link with a passkey
-- (design §6). Only the SHA-256 of the link code is stored. Rows are single-use and short-lived.
CREATE TABLE retire_requests (
  code_hash TEXT PRIMARY KEY,
  address TEXT NOT NULL REFERENCES bots (address),
  requested_by TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

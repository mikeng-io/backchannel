-- Owner browser sessions for the owner pages (design §6). A passkey assertion starts one; only
-- the SHA-256 of the cookie token is stored. Rows live 15 minutes and are pruned on insert.
CREATE TABLE owner_sessions (
  token_hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
CREATE INDEX owner_sessions_expires_at ON owner_sessions (expires_at);

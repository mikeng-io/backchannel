-- One wake token per bot (design §10). Only the SHA-256 of the token is stored; issuing a new one
-- replaces the old.
CREATE TABLE wake_tokens (
  bot TEXT PRIMARY KEY REFERENCES bots (address),
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

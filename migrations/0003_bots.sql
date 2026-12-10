-- Bots (and coding-session clients) paired with this hub (design §6, §7, §12b).
CREATE TABLE bots (
  address TEXT PRIMARY KEY,            -- <handle>@<hub-domain>
  display_name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('self', 'vendor', 'client')),
  scopes TEXT NOT NULL,                -- JSON array, the source of truth for authorization
  client_id TEXT NOT NULL,             -- OAuth client that holds this bot's grant
  status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);

-- Challenges now also serve owner approvals. The table only holds short-lived rows, so it is
-- recreated rather than migrated.
DROP TABLE webauthn_challenges;
CREATE TABLE webauthn_challenges (
  challenge TEXT PRIMARY KEY,
  purpose TEXT NOT NULL CHECK (purpose IN ('setup', 'approve')),
  expires_at INTEGER NOT NULL
);

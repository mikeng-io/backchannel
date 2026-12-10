-- Listing index for threads. Each Thread Durable Object is authoritative for its own membership;
-- these rows are written after the DO accepts a change (design §7).
CREATE TABLE threads (
  id TEXT PRIMARY KEY,                 -- <ulid-or-name>@<hub-domain>
  title TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE memberships (
  thread_id TEXT NOT NULL REFERENCES threads (id),
  bot_address TEXT NOT NULL,
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (thread_id, bot_address)
);
CREATE INDEX memberships_by_bot ON memberships (bot_address);

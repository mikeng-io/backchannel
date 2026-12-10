-- Owner-visible activity log (design §18). Ids, codes and counts only: never secrets, tokens,
-- passkey data or post bodies. Rows older than 30 days are pruned opportunistically.
CREATE TABLE audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  evt TEXT NOT NULL,
  bot TEXT,
  detail TEXT
);
CREATE INDEX audit_events_at ON audit_events (at);
CREATE INDEX audit_events_bot ON audit_events (bot, id);

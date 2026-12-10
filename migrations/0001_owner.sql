-- The single owner of this deployment (ADR 0003). The CHECK makes a second row impossible.
CREATE TABLE owner (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  created_at INTEGER NOT NULL
);

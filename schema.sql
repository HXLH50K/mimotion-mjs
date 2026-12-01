CREATE TABLE IF NOT EXISTS runs (
  planned_ms INTEGER PRIMARY KEY,
  claimed_ms INTEGER NOT NULL,
  finished_ms INTEGER,
  status TEXT NOT NULL,
  detail TEXT
);

CREATE TABLE IF NOT EXISTS token_store (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  cipher TEXT NOT NULL
);

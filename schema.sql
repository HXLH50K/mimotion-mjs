CREATE TABLE IF NOT EXISTS runs (
  slot_hour_ms INTEGER PRIMARY KEY,
  planned_ms INTEGER NOT NULL,
  claimed_ms INTEGER NOT NULL,
  finished_ms INTEGER,
  status TEXT NOT NULL,
  detail TEXT
);

CREATE TABLE IF NOT EXISTS cron_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  minute INTEGER NOT NULL CHECK (minute >= 0 AND minute <= 58),
  updated_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS token_store (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  cipher TEXT NOT NULL
);

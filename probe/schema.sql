CREATE TABLE IF NOT EXISTS probe_start (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  started_ms INTEGER NOT NULL
);
INSERT INTO probe_start (id, started_ms)
VALUES (1, unixepoch() * 1000) ON CONFLICT(id) DO NOTHING;

CREATE TABLE IF NOT EXISTS probe_ticks (
  scheduled_ms INTEGER PRIMARY KEY,
  first_seen_ms INTEGER NOT NULL,
  deliveries INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS probe_slots (
  planned_ms INTEGER PRIMARY KEY,
  observed_ms INTEGER NOT NULL,
  tick_ms INTEGER NOT NULL
);

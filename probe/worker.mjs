const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const UTC_HOURS = [1, 3, 5, 6, 8, 14];

export async function recordTick(db, scheduled, observed) {
  const day = Math.floor(observed / DAY) * DAY;
  const queries = [
    db.prepare(`INSERT INTO probe_ticks (scheduled_ms, first_seen_ms) VALUES (?, ?)
      ON CONFLICT(scheduled_ms) DO UPDATE SET deliveries = deliveries + 1`)
      .bind(scheduled, observed),
  ];
  for (const midnight of [day - DAY, day]) {
    for (const hour of UTC_HOURS) {
      const slot = midnight + hour * HOUR + 37 * 60_000;
      if (slot > observed || observed - slot > 3 * HOUR) continue;
      queries.push(db.prepare(`INSERT INTO probe_slots (planned_ms, observed_ms, tick_ms)
        SELECT ?, ?, ? FROM probe_start WHERE id = 1 AND started_ms <= ?
        ON CONFLICT(planned_ms) DO NOTHING`).bind(slot, observed, scheduled, slot));
    }
  }
  const cutoff = observed - 30 * DAY;
  queries.push(db.prepare("DELETE FROM probe_ticks WHERE scheduled_ms < ?").bind(cutoff),
    db.prepare("DELETE FROM probe_slots WHERE planned_ms < ?").bind(cutoff));
  await db.batch(queries);
}

export default {
  async scheduled(event, env) {
    await recordTick(env.DB, event.scheduledTime, Date.now());
  },
};

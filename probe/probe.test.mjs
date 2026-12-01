import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { recordTick } from "./worker.mjs";

const sql = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
const ms = (time) => Date.parse(`2026-11-${time}+08:00`);
function fixture(start) {
  const conn = new DatabaseSync(":memory:");
  conn.exec(sql("schema.sql"));
  conn.prepare("UPDATE probe_start SET started_ms = ?").run(ms(start));
  const db = {
    prepare: (q) => ({ bind: (...args) => () => conn.prepare(q).run(...args) }),
    batch: async (queries) => { for (const query of queries) query(); },
  };
  return { conn, tick: (time, seen = time) => recordTick(db, ms(time), ms(seen)) };
}

test("records real arrival, ignores pre-deployment slots and deduplicates redeliveries", async () => {
  const { conn, tick } = fixture("26T10:00:00");
  await tick("26T11:40:00", "26T12:10:00");
  await tick("26T11:40:00", "26T12:11:00");
  const rows = conn.prepare("SELECT * FROM probe_slots").all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].planned_ms, ms("26T11:37:00"));
  assert.equal(rows[0].observed_ms, ms("26T12:10:00"));
  assert.equal(conn.prepare("SELECT deliveries FROM probe_ticks").get().deliveries, 2);
  conn.close();
});

test("report exposes all 12 expected slots including expired misses and late recoveries", async () => {
  const { conn, tick } = fixture("22T20:00:00");
  await tick("23T14:40:00");
  // 11:37 is over 3 hours old, 13:37 is recovered, and 14:37 is on time.
  await tick("24T00:10:00");
  const rows = conn.prepare(sql("report.sql")).all();
  assert.equal(rows.length, 12);
  assert.deepEqual(rows.slice(0, 4).map((r) => r.status), ["missed", "missed", "late", "on_time"]);
  assert.deepEqual(rows.slice(2, 4).map((r) => r.delay_minutes), [63, 3]);
  assert.equal(rows[5].delay_minutes, 93);
  assert.equal(rows[0].planned_beijing, "2026-11-23 09:37:00");
  assert.equal(rows[11].planned_beijing, "2026-11-24 22:37:00");
  conn.close();
});

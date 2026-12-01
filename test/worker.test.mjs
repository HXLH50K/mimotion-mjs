import assert from "node:assert/strict";
import { createCipheriv } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { BAND_TEMPLATE } from "../src/band-template.mjs";
import { decryptPrefixed, encryptFixed, encryptPrefixed, formEncode, HM_AES_IV, HM_AES_KEY } from "../src/crypto.mjs";
import worker, { dueSlot, dueSlots, maskUser, runAccounts } from "../src/worker.mjs";
import { applyBandTemplate, getUserDeviceId, stepRange } from "../src/zepp.mjs";

const schemaSql = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");

function makeDb() {
  const conn = new DatabaseSync(":memory:");
  conn.exec(schemaSql);
  const db = {
    prepare(query) {
      let args = [];
      return {
        bind(...values) {
          args = values;
          return this;
        },
        async first() {
          return conn.prepare(query).get(...args) ?? null;
        },
        async all() {
          return { results: conn.prepare(query).all(...args) };
        },
        async run() {
          const info = conn.prepare(query).run(...args);
          return { meta: { changes: Number(info.changes) } };
        },
      };
    },
  };
  return { conn, db };
}

test("login encryption and form encoding match AES-128-CBC and urlencode semantics", async () => {
  const plain = "emailOrPhone=test%40example.com&password=%21secret%2A";
  const actual = Buffer.from(await encryptFixed(new TextEncoder().encode(plain))).toString("hex");
  const expectedVector = "6926acbfe3c7d62ed6a50c5d5cf753efe277f3807ae82cacda727657cb055ecb5cff403a806463259d5bf643ab4596e9289c9ac7268f7316ca9acee148715053";
  assert.equal(actual, expectedVector);

  const cipher = createCipheriv("aes-128-cbc", HM_AES_KEY, HM_AES_IV);
  const nodeHex = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]).toString("hex");
  assert.equal(actual, nodeHex);
  assert.equal(HM_AES_KEY.length, 16);
  assert.equal(HM_AES_IV.length, 16);

  assert.equal(formEncode([["allow_registration=", "a b!*"]]), "allow_registration%3D=a+b%21%2A");

  const key = new TextEncoder().encode("0123456789abcdef");
  const secret = new TextEncoder().encode(JSON.stringify({ ok: true }));
  const encrypted = await encryptPrefixed(secret, key);
  assert.equal(encrypted.length > 16, true);
  const decrypted = await decryptPrefixed(encrypted, key);
  assert.equal(new TextDecoder().decode(decrypted), JSON.stringify({ ok: true }));
});

test("step template, Beijing ranges, slots, and masking behave as expected", () => {
  const out = applyBandTemplate(BAND_TEMPLATE, "2026-11-30", 19000, "AABBCCDDEEFF0011");
  assert.match(out, /2026-11-30/);
  assert.match(out, /ttl%5C%22%3A19000/);
  assert.equal(out.includes("DA932FFFFE8816E7"), false);

  assert.deepEqual(stepRange(Date.parse("2026-11-30T22:37:00+08:00")), [18000, 25000]);
  assert.equal(dueSlot(Date.parse("2026-11-30T09:40:00+08:00")), Date.parse("2026-11-30T09:37:00+08:00"));
  assert.equal(dueSlot(Date.parse("2026-11-30T09:36:00+08:00")), null);
  assert.deepEqual(dueSlots(Date.parse("2026-11-30T11:40:00+08:00")), [
    Date.parse("2026-11-30T09:37:00+08:00"),
    Date.parse("2026-11-30T11:37:00+08:00"),
  ]);
  assert.equal(maskUser("user@example.com"), "use****.com");
  assert.equal(maskUser("123456"), "12***56");
});

test("device lookup prefers deviceType 0 and falls back to watch/band name", async () => {
  const byType = await getUserDeviceId("tok", "u1", async () => new Response(JSON.stringify({
    items: [
      { deviceType: 1, productName: "Mi Band 9", mac: "aa:bb:cc:dd:ee:01" },
      { deviceType: 0, productName: "Scale", deviceId: "11:22:33:44:55:66" },
    ],
  })));
  assert.equal(byType, "112233445566");

  const byName = await getUserDeviceId("tok", "u1", async () => new Response(JSON.stringify({
    items: [{ deviceType: 2, productName: "小米手环 8", mac: "aa:bb:cc:dd:ee:ff" }],
  })));
  assert.equal(byName, "AABBCCDDEEFF");
});

test("runAccounts validates config, submits raw data_json, caches tokens, and retries on expired token", async () => {
  await assert.rejects(() => runAccounts({ CONFIG: "{}", DB: {} }), /数量不匹配/);

  const { conn, db } = makeDb();
  const calls = [];
  let postCount = 0;
  const mockFetch = async (url, init = {}) => {
    calls.push({ url, init });
    if (url.includes("/v2/registrations/tokens")) {
      return new Response(null, { status: 303, headers: { Location: "https://example.com/?access=acc-123" } });
    }
    if (url.includes("/v2/client/login")) {
      return Response.json({ result: "ok", token_info: { login_token: "lt", app_token: `app-${calls.length}`, user_id: "uid-1" } });
    }
    if (url.includes("/v1/device/binds.json")) {
      return Response.json({ items: [{ deviceType: 0, deviceId: "aa:bb:cc:dd:ee:ff" }] });
    }
    if (url.includes("/v1/data/band_data.json")) {
      postCount++;
      assert.equal(init.body.includes("last_deviceid=AABBCCDDEEFF"), true);
      assert.equal(init.body.includes("data_json=%5B%7B%22data_hr%22"), true);
      if (postCount === 2) return Response.json({ message: "token expired" });
      return Response.json({ message: "success" });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const env = {
    CONFIG: JSON.stringify({ USER: "demo@example.com", PWD: "secret", MIN_STEP: 18000, MAX_STEP: 18000 }),
    AES_KEY: "0123456789abcdef",
    DB: db,
  };

  const first = await runAccounts(env, mockFetch);
  assert.equal(first.success, 1);
  assert.equal(first.failed, 0);
  assert.equal(conn.prepare("SELECT COUNT(*) AS n FROM token_store").get().n, 1);

  // Second run reuses cached token, hits simulated expiry, re-logs in, and succeeds.
  const second = await runAccounts(env, mockFetch);
  assert.equal(second.success, 1);
  assert.equal(postCount, 3);
  conn.close();
});

test("scheduled handler skips missing config, claims subsequent slots promptly, and deduplicates", async () => {
  const { conn, db } = makeDb();
  const realNow = Date.now;
  const realFetch = globalThis.fetch;
  let fetchCalls = 0;

  globalThis.fetch = async (url) => {
    fetchCalls++;
    if (url.includes("/v2/registrations/tokens")) {
      return new Response(null, { status: 303, headers: { Location: "https://example.com/?access=acc" } });
    }
    if (url.includes("/v2/client/login")) {
      return Response.json({ result: "ok", token_info: { login_token: "lt", app_token: "at", user_id: "uid" } });
    }
    if (url.includes("/v1/device/binds.json")) return Response.json({ items: [] });
    if (url.includes("/v1/data/band_data.json")) return Response.json({ message: "success" });
    throw new Error(`Unexpected URL: ${url}`);
  };

  try {
    // Missing CONFIG should not claim any slot.
    Date.now = () => Date.parse("2026-11-30T09:40:00+08:00");
    await worker.scheduled({}, { DB: db });
    assert.equal(conn.prepare("SELECT COUNT(*) AS n FROM runs").get().n, 0);

    const env = { CONFIG: JSON.stringify({ USER: "demo@example.com", PWD: "secret" }), DB: db };

    // 09:40 claims 09:37 slot.
    await worker.scheduled({}, env);
    // Repeat at 09:50 does nothing.
    Date.now = () => Date.parse("2026-11-30T09:50:00+08:00");
    await worker.scheduled({}, env);
    assert.equal(conn.prepare("SELECT COUNT(*) AS n FROM runs").get().n, 1);

    // 11:40 still sees 09:37 in the 3h window, skips it, and immediately claims 11:37.
    Date.now = () => Date.parse("2026-11-30T11:40:00+08:00");
    await worker.scheduled({}, env);
    const rows = conn.prepare("SELECT planned_ms, status FROM runs ORDER BY planned_ms").all().map((row) => ({ ...row }));
    assert.deepEqual(rows, [
      { planned_ms: Date.parse("2026-11-30T09:37:00+08:00"), status: "ok" },
      { planned_ms: Date.parse("2026-11-30T11:37:00+08:00"), status: "ok" },
    ]);
    assert.equal(fetchCalls > 0, true);
  } finally {
    Date.now = realNow;
    globalThis.fetch = realFetch;
    conn.close();
  }
});

import { BAND_TEMPLATE } from "./band-template.mjs";
import { base64ToBytes, bytesToBase64, decryptPrefixed, encryptPrefixed } from "./crypto.mjs";
import { applyBandTemplate, beijingParts, getUserDeviceId, grantLoginTokens, loginAccessToken, normalizeUser, stepRange } from "./zepp.mjs";

const HOUR = 3_600_000;
const MINUTE = 60_000;
const DAY = 24 * HOUR;
export const DEFAULT_CRON_HOURS = [0, 2, 4, 6, 8, 14];
const encoder = new TextEncoder();

export function parseCronHours(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return [...DEFAULT_CRON_HOURS];
  const tokens = String(raw).split(",").map((part) => part.trim());
  if (!tokens.length || tokens.some((token) => !/^\d+$/.test(token))) {
    throw new Error("CRON_HOURS 格式无效，请填写逗号分隔的 0-23 UTC 小时，例如 0,2,4,6,8,14");
  }
  const hours = tokens.map((token) => Number(token));
  if (hours.some((hour) => hour < 0 || hour > 23)) {
    throw new Error("CRON_HOURS 格式无效，请填写逗号分隔的 0-23 UTC 小时，例如 0,2,4,6,8,14");
  }
  return [...new Set(hours)].sort((a, b) => a - b);
}

export function resolveCronHours(env) {
  if (env.CRON_HOURS !== undefined && env.CRON_HOURS !== null && String(env.CRON_HOURS).trim() !== "") {
    return parseCronHours(env.CRON_HOURS);
  }
  if (env.CONFIG) {
    try {
      const config = JSON.parse(env.CONFIG);
      if (config.CRON_HOURS !== undefined && config.CRON_HOURS !== null && String(config.CRON_HOURS).trim() !== "") {
        return parseCronHours(config.CRON_HOURS);
      }
    } catch {
      // CONFIG format errors are surfaced by runAccounts when a slot executes.
    }
  }
  return [...DEFAULT_CRON_HOURS];
}

// Matches upstream cron_convert.sh: $((RANDOM % 59)) -> integer in [0, 58].
export function randomMinute() {
  return Math.floor(Math.random() * 59);
}

export function dueSlots(observed, hours = DEFAULT_CRON_HOURS, minute = 0) {
  const day = Math.floor(observed / DAY) * DAY;
  const slots = [];
  for (const midnight of [day - DAY, day]) {
    for (const hour of hours) {
      const slotHour = midnight + hour * HOUR;
      const planned = slotHour + minute * MINUTE;
      if (planned <= observed && observed - planned <= 3 * HOUR) slots.push({ slotHour, planned });
    }
  }
  return slots.sort((a, b) => a.planned - b.planned);
}

export function dueSlot(observed, hours = DEFAULT_CRON_HOURS, minute = 0) {
  return dueSlots(observed, hours, minute)[0] ?? null;
}

export function maskUser(user) {
  const value = String(user);
  if (value.length <= 8) {
    const count = Math.max(Math.floor(value.length / 3), 1);
    return `${value.slice(0, count)}***${value.slice(-count)}`;
  }
  return `${value.slice(0, 3)}****${value.slice(-4)}`;
}

async function loadTokens(db, key) {
  const row = await db.prepare("SELECT cipher FROM token_store WHERE id = 1").first();
  if (!row) return {};
  try {
    return JSON.parse(new TextDecoder().decode(await decryptPrefixed(base64ToBytes(row.cipher), key)));
  } catch {
    return {};
  }
}

async function saveTokens(db, key, tokens) {
  const cipher = bytesToBase64(await encryptPrefixed(encoder.encode(JSON.stringify(tokens)), key));
  await db.prepare("INSERT INTO token_store (id, cipher) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET cipher = excluded.cipher").bind(cipher).run();
}

async function postSteps(template, appToken, userId, step, deviceId, today, fetchImpl) {
  const dataJson = applyBandTemplate(template, today, step, deviceId);
  const target = deviceId || "DA932FFFFE8816E7";
  const response = await fetchImpl(`https://api-mifit-cn.huami.com/v1/data/band_data.json?&t=${Date.now()}&r=${crypto.randomUUID()}`, {
    method: "POST",
    headers: { apptoken: appToken, "content-type": "application/x-www-form-urlencoded" },
    body: `userid=${userId}&last_sync_data_time=1597306380&device_type=0&last_deviceid=${target}&data_json=${dataJson}`,
  });
  if (!response.ok) return [false, `请求修改步数异常：${response.status}`];
  const data = await response.json();
  return [data.message === "success", data.message || "unknown"];
}

export async function runAccounts(env, fetchImpl = fetch, now = Date.now()) {
  const config = JSON.parse(env.CONFIG);
  const users = String(config.USER || "").split("#");
  const passwords = String(config.PWD || "").split("#");
  if (!users[0] || users.length !== passwords.length) throw new Error("账号和密码数量不匹配");
  const key = encoder.encode(env.AES_KEY || "");
  const canStore = key.length === 16;
  const tokens = canStore ? await loadTokens(env.DB, key) : {};
  const [minStep, maxStep] = stepRange(now, Number(config.MIN_STEP || 18000), Number(config.MAX_STEP || 25000));
  const results = [];
  for (const [index, rawUser] of users.entries()) {
    const { user, isPhone } = normalizeUser(rawUser);
    const saved = tokens[user] || {};
    const deviceId = saved.device_id || crypto.randomUUID();
    let appToken = saved.app_token;
    let userId = saved.user_id;
    const loginFresh = async () => {
      const [access, loginError] = await loginAccessToken(user, passwords[index], fetchImpl);
      if (!access) return loginError;
      const [loginToken, grantedApp, grantedUser, grantError] = await grantLoginTokens(access, deviceId, isPhone, fetchImpl);
      if (!loginToken) return grantError;
      appToken = grantedApp;
      userId = grantedUser;
      tokens[user] = { ...saved, ...tokens[user], access_token: access, login_token: loginToken, app_token: appToken, user_id: userId, device_id: deviceId };
      return null;
    };
    const ensureBoundDevice = async () => {
      if (appToken && userId && !tokens[user]?.bound_device_id) {
        const boundDeviceId = await getUserDeviceId(appToken, userId, fetchImpl);
        if (boundDeviceId) tokens[user] = { ...(tokens[user] || saved), bound_device_id: boundDeviceId };
      }
    };
    if (!appToken) {
      const loginError = await loginFresh();
      if (loginError) {
        results.push({ user: maskUser(user), ok: false, message: loginError });
        continue;
      }
    }
    await ensureBoundDevice();
    const step = minStep + Math.floor(Math.random() * (maxStep - minStep + 1));
    const today = beijingParts(now).date;
    let [ok, message] = await postSteps(BAND_TEMPLATE, appToken, userId, step, tokens[user]?.bound_device_id, today, fetchImpl);
    if (!ok && saved.app_token) {
      const loginError = await loginFresh();
      if (!loginError) {
        await ensureBoundDevice();
        [ok, message] = await postSteps(BAND_TEMPLATE, appToken, userId, step, tokens[user]?.bound_device_id, today, fetchImpl);
      }
    }
    results.push({ user: maskUser(user), ok, message: `修改步数（${step}）[${message}]` });
  }
  if (canStore) await saveTokens(env.DB, key, tokens);
  const success = results.filter((item) => item.ok).length;
  return { total: users.length, success, failed: users.length - success, results };
}

async function loadOrInitMinute(db, observed, rollMinute) {
  const row = await db.prepare("SELECT minute FROM cron_state WHERE id = 1").first();
  if (row && Number.isInteger(row.minute) && row.minute >= 0 && row.minute <= 58) return row.minute;
  const initial = rollMinute();
  await db.prepare("INSERT INTO cron_state (id, minute, updated_ms) VALUES (1, ?, ?) ON CONFLICT(id) DO NOTHING")
    .bind(initial, observed)
    .run();
  const saved = await db.prepare("SELECT minute FROM cron_state WHERE id = 1").first();
  return saved ? saved.minute : initial;
}

async function saveMinute(db, minute, updated) {
  await db.prepare("INSERT INTO cron_state (id, minute, updated_ms) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET minute = excluded.minute, updated_ms = excluded.updated_ms")
    .bind(minute, updated)
    .run();
}

export async function runScheduled(env, { now = Date.now(), rollMinute = randomMinute, fetchImpl = fetch } = {}) {
  if (!env.CONFIG) return null;
  const hours = resolveCronHours(env);
  const minute = await loadOrInitMinute(env.DB, now, rollMinute);
  const candidates = dueSlots(now, hours, minute);
  if (!candidates.length) return null;

  const placeholders = candidates.map(() => "?").join(", ");
  const existing = await env.DB.prepare(`SELECT slot_hour_ms FROM runs WHERE slot_hour_ms IN (${placeholders})`)
    .bind(...candidates.map((item) => item.slotHour))
    .all();
  const recorded = new Set((existing.results || []).map((row) => row.slot_hour_ms));

  let chosen = null;
  for (const candidate of candidates) {
    if (recorded.has(candidate.slotHour)) continue;
    const claim = await env.DB.prepare(
      "INSERT INTO runs (slot_hour_ms, planned_ms, claimed_ms, status) VALUES (?, ?, ?, 'running') ON CONFLICT(slot_hour_ms) DO NOTHING"
    ).bind(candidate.slotHour, candidate.planned, now).run();
    if (claim.meta.changes === 1) {
      chosen = candidate;
      break;
    }
  }
  if (!chosen) return null;

  try {
    const summary = await runAccounts(env, fetchImpl, now);
    const finished = Date.now();
    let nextMinute = null;
    if (summary.failed === 0) {
      nextMinute = rollMinute();
      await saveMinute(env.DB, nextMinute, finished);
    }
    const status = summary.failed ? "partial" : "ok";
    const detail = nextMinute === null ? { ...summary, minute } : { ...summary, minute, next_minute: nextMinute };
    await env.DB.prepare("UPDATE runs SET finished_ms = ?, status = ?, detail = ? WHERE slot_hour_ms = ?")
      .bind(finished, status, JSON.stringify(detail), chosen.slotHour)
      .run();
    await env.DB.prepare("DELETE FROM runs WHERE slot_hour_ms < ?").bind(now - 30 * DAY).run();
    return { slot: chosen, status, minute, nextMinute, summary };
  } catch (error) {
    const message = String(error).slice(0, 300);
    await env.DB.prepare("UPDATE runs SET finished_ms = ?, status = 'error', detail = ? WHERE slot_hour_ms = ?")
      .bind(Date.now(), message, chosen.slotHour)
      .run();
    await env.DB.prepare("DELETE FROM runs WHERE slot_hour_ms < ?").bind(now - 30 * DAY).run();
    return { slot: chosen, status: "error", minute, nextMinute: null, error: message };
  }
}

export default {
  async scheduled(event, env) {
    await runScheduled(env);
  },
};

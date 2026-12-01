import { BAND_TEMPLATE } from "./band-template.mjs";
import { base64ToBytes, bytesToBase64, decryptPrefixed, encryptPrefixed } from "./crypto.mjs";
import { applyBandTemplate, beijingParts, getUserDeviceId, grantLoginTokens, loginAccessToken, normalizeUser, stepRange } from "./zepp.mjs";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const UTC_HOURS = [1, 3, 5, 6, 8, 14];
const encoder = new TextEncoder();

export function dueSlots(observed) {
  const day = Math.floor(observed / DAY) * DAY;
  const slots = [];
  for (const midnight of [day - DAY, day]) {
    for (const hour of UTC_HOURS) {
      const slot = midnight + hour * HOUR + 37 * 60_000;
      if (slot <= observed && observed - slot <= 3 * HOUR) slots.push(slot);
    }
  }
  return slots.sort((a, b) => a - b);
}

export function dueSlot(observed) {
  return dueSlots(observed)[0] ?? null;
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

export async function runAccounts(env, fetchImpl = fetch) {
  const config = JSON.parse(env.CONFIG);
  const users = String(config.USER || "").split("#");
  const passwords = String(config.PWD || "").split("#");
  if (!users[0] || users.length !== passwords.length) throw new Error("账号和密码数量不匹配");
  const key = encoder.encode(env.AES_KEY || "");
  const canStore = key.length === 16;
  const tokens = canStore ? await loadTokens(env.DB, key) : {};
  const now = Date.now();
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

export default {
  async scheduled(event, env) {
    if (!env.CONFIG) return;
    const observed = Date.now();
    let planned = null;
    for (const slot of dueSlots(observed)) {
      const claim = await env.DB.prepare("INSERT INTO runs (planned_ms, claimed_ms, status) VALUES (?, ?, 'running') ON CONFLICT(planned_ms) DO NOTHING").bind(slot, observed).run();
      if (claim.meta.changes === 1) {
        planned = slot;
        break;
      }
    }
    if (!planned) return;
    try {
      const summary = await runAccounts(env);
      await env.DB.prepare("UPDATE runs SET finished_ms = ?, status = ?, detail = ? WHERE planned_ms = ?")
        .bind(Date.now(), summary.failed ? "partial" : "ok", JSON.stringify(summary), planned)
        .run();
    } catch (error) {
      await env.DB.prepare("UPDATE runs SET finished_ms = ?, status = 'error', detail = ? WHERE planned_ms = ?")
        .bind(Date.now(), String(error).slice(0, 300), planned)
        .run();
    }
    await env.DB.prepare("DELETE FROM runs WHERE planned_ms < ?").bind(observed - 30 * DAY).run();
  },
};

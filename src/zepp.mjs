import { HM_AES_IV, HM_AES_KEY, encryptFixed, formEncode } from "./crypto.mjs";

const APP = "com.xiaomi.hm.health";

function accessFrom(location) {
  return new URL(location, "https://api-user.zepp.com").searchParams.get("access");
}

export async function loginAccessToken(user, password, fetchImpl = fetch) {
  const plain = formEncode([
    ["emailOrPhone", user],
    ["password", password],
    ["state", "REDIRECTION"],
    ["client_id", "HuaMi"],
    ["country_code", "CN"],
    ["token", "access"],
    ["redirect_uri", "https://s3-us-west-2.amazonaws.com/hm-registration/successsignin.html"],
  ]);
  const body = await encryptFixed(new TextEncoder().encode(plain), HM_AES_KEY, HM_AES_IV);
  const response = await fetchImpl("https://api-user.zepp.com/v2/registrations/tokens", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      "user-agent": "MiFit6.14.0 (M2007J1SC; Android 12; Density/2.75)",
      app_name: APP,
      appname: APP,
      appplatform: "android_phone",
      "x-hm-ekv": "1",
      "hm-privacy-ceip": "false",
    },
    body,
    redirect: "manual",
  });
  if (response.status !== 303) return [null, `登录异常，status: ${response.status}`];
  const location = response.headers.get("Location") || "";
  const code = accessFrom(location);
  return code ? [code, null] : [null, "获取accessToken失败"];
}

export async function grantLoginTokens(accessToken, deviceId, isPhone, fetchImpl = fetch) {
  const fields = isPhone
    ? [["app_name", APP], ["app_version", "6.14.0"], ["code", accessToken], ["country_code", "CN"], ["device_id", deviceId], ["device_model", "phone"], ["grant_type", "access_token"], ["third_name", "huami_phone"]]
    : [["allow_registration=", "false"], ["app_name", APP], ["app_version", "6.14.0"], ["code", accessToken], ["country_code", "CN"], ["device_id", deviceId], ["device_model", "android_phone"], ["dn", "account.zepp.com,api-user.zepp.com,api-mifit.zepp.com,api-watch.zepp.com,app-analytics.zepp.com,api-analytics.huami.com,auth.zepp.com"], ["grant_type", "access_token"], ["lang", "zh_CN"], ["os_version", "1.5.0"], ["source", "com.xiaomi.hm.health:6.14.0:50818"], ["third_name", "email"]];
  const response = await fetchImpl("https://account.huami.com/v2/client/login", {
    method: "POST",
    headers: { app_name: APP, "x-request-id": crypto.randomUUID(), "accept-language": "zh-CN", appname: APP, cv: "50818_6.14.0", v: "2.0", appplatform: "android_phone", "content-type": "application/x-www-form-urlencoded; charset=UTF-8" },
    body: formEncode(fields),
  });
  const data = await response.json();
  if (data.result !== "ok") return [null, null, null, `客户端登录失败：${data.result}`];
  const info = data.token_info || {};
  return [info.login_token, info.app_token, info.user_id, null];
}

export function applyBandTemplate(template, today, step, deviceId) {
  const date = template.match(/date%22%3A%22(.*?)%22%2C%22data/)?.[1];
  const oldStep = template.match(/ttl%5C%22%3A(.*?)%2C%5C%22dis/)?.[1];
  if (!date || !oldStep) throw new Error("step template is not recognizable");
  let out = template.replaceAll(date, today).replaceAll(oldStep, String(step));
  if (deviceId) out = out.replaceAll("DA932FFFFE8816E7", deviceId);
  return out;
}

export function beijingParts(ms = Date.now()) {
  const shifted = new Date(ms + 8 * 3_600_000);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    date: shifted.toISOString().slice(0, 10),
  };
}

export function stepRange(ms, minStep = 18000, maxStep = 25000) {
  const { hour, minute } = beijingParts(ms);
  const rate = Math.min((hour * 60 + minute) / (22 * 60), 1);
  return [Math.trunc(rate * minStep), Math.trunc(rate * maxStep)];
}

export function normalizeUser(user) {
  const value = String(user);
  if (value.startsWith("+86") || value.includes("@")) return { user: value, isPhone: value.startsWith("+86") };
  return { user: `+86${value}`, isPhone: true };
}

export async function getUserDeviceId(appToken, userId, fetchImpl = fetch) {
  const response = await fetchImpl(`https://api-mifit-cn.huami.com/v1/device/binds.json?userid=${encodeURIComponent(userId)}`, {
    headers: { apptoken: appToken, "user-agent": "MiFit6.14.0 (M2007J1SC; Android 12; Density/2.75)" },
  });
  if (!response.ok) return null;
  const data = await response.json();
  const items = Array.isArray(data.items) ? data.items : [];
  const pick = (item) => {
    const id = item.deviceId || item.mac;
    return id ? String(id).replaceAll(":", "").toUpperCase() : null;
  };
  for (const item of items) {
    if (item.deviceType === 0) {
      const id = pick(item);
      if (id) return id;
    }
  }
  for (const item of items) {
    const name = String(item.productName || "").toLowerCase();
    if (["band", "watch", "手环", "手表"].some((key) => name.includes(key))) {
      const id = pick(item);
      if (id) return id;
    }
  }
  return null;
}

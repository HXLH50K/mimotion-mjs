const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const HM_AES_KEY = encoder.encode("xeNtBVqzDc6tuNTh");
export const HM_AES_IV = encoder.encode("MAAAYAAAAAAAAABg");

async function aesKey(raw, usage) {
  return crypto.subtle.importKey("raw", raw, "AES-CBC", false, [usage]);
}

export async function encryptFixed(plain, key = HM_AES_KEY, iv = HM_AES_IV) {
  const imported = await aesKey(key, "encrypt");
  return new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CBC", iv }, imported, plain));
}

export async function encryptPrefixed(plain, key) {
  const iv = crypto.getRandomValues(new Uint8Array(16));
  const imported = await aesKey(key, "encrypt");
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CBC", iv }, imported, plain));
  const out = new Uint8Array(iv.length + body.length);
  out.set(iv);
  out.set(body, iv.length);
  return out;
}

export async function decryptPrefixed(data, key) {
  const iv = data.slice(0, 16);
  const body = data.slice(16);
  const imported = await aesKey(key, "decrypt");
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-CBC", iv }, imported, body));
}

export function quotePlus(value) {
  return encodeURIComponent(String(value))
    .replace(/%[0-9a-f]{2}/gi, (part) => part.toUpperCase())
    .replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, "+");
}

export function formEncode(fields) {
  return fields.map(([key, value]) => `${quotePlus(key)}=${quotePlus(value)}`).join("&");
}

export function bytesToBase64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function base64ToBytes(value) {
  const binary = atob(value);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export function utf8(bytes) {
  return decoder.decode(bytes);
}

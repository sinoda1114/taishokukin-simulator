export const CONSULT_PASS_COOKIE = "taishoku_pass";
export const CONSULT_PASS_PATH = "/api/consult";
export const CONSULT_PASS_TTL_SECONDS = 30 * 60;

const KEY_LABEL = "taishoku:consult-pass:v1";
const VERSION = 1;
const NONCE_BYTES = 16;

/** `ip` is the per-IP rate-limit key (IPv4 as is, IPv6 as its /64), so a pass replayed from another client fails. */
type PassPayload = { v: typeof VERSION; exp: number; n: string; ip: string };

const encoder = new TextEncoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try {
    const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

async function hmacKey(raw: BufferSource, usage: "sign" | "verify"): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

/** HMAC-SHA256(TURNSTILE_SECRET_KEY, "taishoku:consult-pass:v1"), so the pass key needs no env var of its own. */
async function passKey(secret: string, usage: "sign" | "verify"): Promise<CryptoKey> {
  const root = await hmacKey(encoder.encode(secret), "sign");
  const derived = await crypto.subtle.sign("HMAC", root, encoder.encode(KEY_LABEL));
  return hmacKey(derived, usage);
}

function readPayload(bytes: Uint8Array): PassPayload | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object") return null;
  const { v, exp, n, ip } = parsed as Record<string, unknown>;
  if (v !== VERSION || !Number.isSafeInteger(exp) || typeof n !== "string" || typeof ip !== "string") return null;
  return { v, exp: exp as number, n, ip };
}

export async function issueConsultPass(secret: string, ipKey: string): Promise<string> {
  const payload: PassPayload = {
    v: VERSION,
    exp: Math.floor(Date.now() / 1000) + CONSULT_PASS_TTL_SECONDS,
    n: toBase64Url(crypto.getRandomValues(new Uint8Array(NONCE_BYTES))),
    ip: ipKey,
  };
  const body = encoder.encode(JSON.stringify(payload));
  const signature = await crypto.subtle.sign("HMAC", await passKey(secret, "sign"), body);
  return `${toBase64Url(body)}.${toBase64Url(new Uint8Array(signature))}`;
}

/** `crypto.subtle.verify` compares the MAC in constant time. */
export async function isValidConsultPass(
  secret: string,
  value: string | undefined,
  ipKey: string,
): Promise<boolean> {
  const [encodedBody, encodedSignature, ...rest] = value?.split(".") ?? [];
  if (!encodedBody || !encodedSignature || rest.length > 0) return false;
  const body = fromBase64Url(encodedBody);
  const signature = fromBase64Url(encodedSignature);
  if (!body || !signature) return false;
  const signed = await crypto.subtle.verify("HMAC", await passKey(secret, "verify"), signature, body);
  if (!signed) return false;
  const payload = readPayload(body);
  return payload !== null && payload.exp > Math.floor(Date.now() / 1000) && payload.ip === ipKey;
}

export function readConsultPassCookie(headers: Headers): string | undefined {
  for (const part of headers.get("cookie")?.split(";") ?? []) {
    const separator = part.indexOf("=");
    if (separator === -1) continue;
    if (part.slice(0, separator).trim() === CONSULT_PASS_COOKIE) return part.slice(separator + 1).trim();
  }
  return undefined;
}

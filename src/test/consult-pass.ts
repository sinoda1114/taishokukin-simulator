const encoder = new TextEncoder();

function base64Url(bytes: ArrayBuffer | Uint8Array): string {
  return Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).toString("base64url");
}

async function hmac(key: BufferSource, data: BufferSource): Promise<ArrayBuffer> {
  const imported = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", imported, data);
}

/**
 * Signs a pass cookie straight from the spec, independent of the app's own signer:
 * base64url(payload).base64url(HMAC-SHA256(HMAC-SHA256(secret, "<app>:consult-pass:v1"), payload)).
 */
export async function signPassCookie(secret: string, payload: unknown, app = "taishoku"): Promise<string> {
  const key = await hmac(encoder.encode(secret), encoder.encode(`${app}:consult-pass:v1`));
  const body = encoder.encode(JSON.stringify(payload));
  return `${base64Url(body)}.${base64Url(await hmac(key, body))}`;
}

export function passPayload(expiresInSeconds: number, overrides: Record<string, unknown> = {}) {
  return {
    v: 1,
    exp: Math.floor(Date.now() / 1000) + expiresInSeconds,
    n: "AAAAAAAAAAAAAAAAAAAAAA",
    ip: "203.0.113.5",
    ...overrides,
  };
}

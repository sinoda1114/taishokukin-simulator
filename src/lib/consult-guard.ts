import {
  CONSULT_BUSY,
  CONSULT_DAILY_LIMIT,
  CONSULT_UNAVAILABLE,
  CONSULT_VERIFY_FAILED,
} from "@/lib/consult-copy";
import {
  createQuotaRules,
  readUpstashConfig,
  takeConsultQuota,
  type ConsultEnv,
  type QuotaRule,
  type UpstashConfig,
} from "@/lib/consult-quota";

export type ConsultDenial = { status: 403 | 429 | 503; error: string };

export type ConsultGuardDeps = {
  env: ConsultEnv;
  quotaRules: (config: UpstashConfig) => QuotaRule[];
};

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const SITEVERIFY_TIMEOUT_MS = 5000;
const SHARED_IP = "unknown";

const UNAVAILABLE: ConsultDenial = { status: 503, error: CONSULT_UNAVAILABLE };

let cachedRules: { config: UpstashConfig; rules: QuotaRule[] } | null = null;

function cachedQuotaRules(config: UpstashConfig): QuotaRule[] {
  const same = cachedRules?.config.url === config.url && cachedRules.config.token === config.token;
  if (!same || !cachedRules) cachedRules = { config, rules: createQuotaRules(config) };
  return cachedRules.rules;
}

const defaultDeps = (): ConsultGuardDeps => ({ env: process.env, quotaRules: cachedQuotaRules });

export function consultClientIp(headers: Headers): string {
  const realIp = headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || SHARED_IP;
}

async function verifyTurnstile(secret: string, token: string, ip: string): Promise<boolean> {
  const form = new URLSearchParams({ secret, response: token });
  if (ip !== SHARED_IP) form.set("remoteip", ip);
  try {
    const response = await fetch(SITEVERIFY_URL, {
      method: "POST",
      body: form,
      cache: "no-store",
      signal: AbortSignal.timeout(SITEVERIFY_TIMEOUT_MS),
    });
    if (!response.ok) return false;
    const body: unknown = await response.json();
    return typeof body === "object" && body !== null && (body as { success?: unknown }).success === true;
  } catch {
    return false;
  }
}

/**
 * Turnstile, then the durable quota. Both are enforced whenever the app runs on Vercel
 * (production or preview) and fail closed there; local dev and tests skip them.
 */
export async function guardConsult(
  input: { turnstileToken: string | undefined; headers: Headers },
  deps: ConsultGuardDeps = defaultDeps(),
): Promise<ConsultDenial | null> {
  if (!deps.env.VERCEL_ENV?.trim()) return null;

  const ip = consultClientIp(input.headers);
  const secret = deps.env.TURNSTILE_SECRET_KEY?.trim();
  if (!secret) return UNAVAILABLE;
  if (!input.turnstileToken || !(await verifyTurnstile(secret, input.turnstileToken, ip))) {
    return { status: 403, error: CONSULT_VERIFY_FAILED };
  }

  const config = readUpstashConfig(deps.env);
  if (!config) return UNAVAILABLE;
  try {
    const verdict = await takeConsultQuota(deps.quotaRules(config), ip);
    if (verdict === "busy") return { status: 429, error: CONSULT_BUSY };
    if (verdict === "daily") return { status: 429, error: CONSULT_DAILY_LIMIT };
    return null;
  } catch {
    return UNAVAILABLE;
  }
}

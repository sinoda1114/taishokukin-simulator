import {
  CONSULT_BUSY,
  CONSULT_CHECK_REQUIRED,
  CONSULT_DAILY_LIMIT,
  CONSULT_UNAVAILABLE,
  CONSULT_VERIFY_FAILED,
} from "@/lib/consult-copy";
import { isValidConsultPass, issueConsultPass, readConsultPassCookie } from "@/lib/consult-pass";
import {
  createQuotaRules,
  quotaIpKey,
  readUpstashConfig,
  takeConsultQuota,
  type ConsultEnv,
  type QuotaRule,
  type UpstashConfig,
} from "@/lib/consult-quota";

export type ConsultDenial = { status: 403 | 429 | 503; error: string; code?: "turnstile_required" };

/** `issuedPass` is a fresh pass cookie value whenever this request just passed siteverify, even if a later check denies it. */
export type ConsultGuardResult = { denial: ConsultDenial | null; issuedPass: string | null };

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

async function checkHuman(secret: string, input: ConsultGuardInput, ip: string): Promise<ConsultGuardResult> {
  const ipKey = quotaIpKey(ip);
  if (await isValidConsultPass(secret, readConsultPassCookie(input.headers), ipKey)) {
    return { denial: null, issuedPass: null };
  }
  if (!input.turnstileToken) {
    return { denial: { status: 403, error: CONSULT_CHECK_REQUIRED, code: "turnstile_required" }, issuedPass: null };
  }
  if (!(await verifyTurnstile(secret, input.turnstileToken, ip))) {
    return { denial: { status: 403, error: CONSULT_VERIFY_FAILED }, issuedPass: null };
  }
  return { denial: null, issuedPass: await issueConsultPass(secret, ipKey) };
}

async function checkQuota(deps: ConsultGuardDeps, ip: string): Promise<ConsultDenial | null> {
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

export type ConsultGuardInput = { turnstileToken: string | undefined; headers: Headers };

/**
 * Turnstile (or a pass cookie from an earlier Turnstile success), then the durable quota on every request.
 * Both are enforced whenever the app runs on Vercel (production or preview) and fail closed there;
 * local dev and tests skip them.
 */
export async function guardConsult(
  input: ConsultGuardInput,
  deps: ConsultGuardDeps = defaultDeps(),
): Promise<ConsultGuardResult> {
  if (!deps.env.VERCEL_ENV?.trim()) return { denial: null, issuedPass: null };

  const ip = consultClientIp(input.headers);
  const secret = deps.env.TURNSTILE_SECRET_KEY?.trim();
  if (!secret) return { denial: UNAVAILABLE, issuedPass: null };
  const human = await checkHuman(secret, input, ip);
  if (human.denial) return human;
  return { denial: await checkQuota(deps, ip), issuedPass: human.issuedPass };
}

import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

export type QuotaVerdict = "ok" | "busy" | "daily";

export type QuotaLimiter = {
  limit(identifier: string): Promise<{ success: boolean; reason?: string }>;
};

export type QuotaRule = {
  limiter: QuotaLimiter;
  scope: "ip" | "app";
  denial: Exclude<QuotaVerdict, "ok">;
};

export type UpstashConfig = { url: string; token: string };
export type ConsultEnv = Readonly<Record<string, string | undefined>>;

const KEY_PREFIX = "taishoku:consult";
const APP_IDENTIFIER = "all";
const REDIS_TIMEOUT_MS = 3000;

export function readUpstashConfig(env: ConsultEnv): UpstashConfig | null {
  const url = (env.UPSTASH_REDIS_REST_URL ?? env.KV_REST_API_URL)?.trim();
  const token = (env.UPSTASH_REDIS_REST_TOKEN ?? env.KV_REST_API_TOKEN)?.trim();
  return url && token ? { url, token } : null;
}

export function createQuotaRules(config: UpstashConfig): QuotaRule[] {
  const redis = new Redis({
    url: config.url,
    token: config.token,
    retry: { retries: 1 },
    signal: () => AbortSignal.timeout(REDIS_TIMEOUT_MS),
  });
  const limiter = (name: string, window: ReturnType<typeof Ratelimit.fixedWindow>) =>
    new Ratelimit({ redis, limiter: window, prefix: `${KEY_PREFIX}:${name}`, timeout: 0, analytics: false });
  return [
    { limiter: limiter("ip-minute", Ratelimit.slidingWindow(8, "60 s")), scope: "ip", denial: "busy" },
    { limiter: limiter("ip-day", Ratelimit.fixedWindow(30, "1 d")), scope: "ip", denial: "daily" },
    { limiter: limiter("app-day", Ratelimit.fixedWindow(300, "1 d")), scope: "app", denial: "daily" },
  ];
}

/**
 * Rules run in order and stop at the first denial, so a client already over its own
 * limit never spends the app-wide budget. Throws when Redis cannot answer.
 */
export async function takeConsultQuota(rules: readonly QuotaRule[], ip: string): Promise<QuotaVerdict> {
  for (const rule of rules) {
    const result = await rule.limiter.limit(rule.scope === "ip" ? ip : APP_IDENTIFIER);
    if (result.reason === "timeout") throw new Error("quota timeout");
    if (!result.success) return rule.denial;
  }
  return "ok";
}

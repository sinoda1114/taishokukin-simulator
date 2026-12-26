import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { isIPv4, isIPv6 } from "node:net";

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

type RatelimitConfig = ConstructorParameters<typeof Ratelimit>[0];

const APP_IDENTIFIER = "all";
const REDIS_TIMEOUT_MS = 3000;

export function readUpstashConfig(env: ConsultEnv): UpstashConfig | null {
  const url = (env.UPSTASH_REDIS_REST_URL ?? env.KV_REST_API_URL)?.trim();
  const token = (env.UPSTASH_REDIS_REST_TOKEN ?? env.KV_REST_API_TOKEN)?.trim();
  return url && token ? { url, token } : null;
}

function limiterFactory(config: UpstashConfig, keyPrefix: string) {
  const redis = new Redis({
    url: config.url,
    token: config.token,
    retry: { retries: 1 },
    signal: () => AbortSignal.timeout(REDIS_TIMEOUT_MS),
  });
  return (name: string, window: RatelimitConfig["limiter"], ephemeralCache?: false) =>
    new Ratelimit({
      redis,
      limiter: window,
      prefix: `${keyPrefix}:${name}`,
      timeout: 0,
      analytics: false,
      ...(ephemeralCache === false ? { ephemeralCache } : {}),
    });
}

export function createQuotaRules(config: UpstashConfig): QuotaRule[] {
  const limiter = limiterFactory(config, "taishoku:consult");
  return [
    // The local deny cache holds a denial until the fixed window ends, which outlasts a sliding window's real reopening.
    { limiter: limiter("ip-minute", Ratelimit.slidingWindow(8, "60 s"), false), scope: "ip", denial: "busy" },
    { limiter: limiter("ip-day", Ratelimit.fixedWindow(30, "1 d")), scope: "ip", denial: "daily" },
    { limiter: limiter("app-day", Ratelimit.fixedWindow(300, "1 d")), scope: "app", denial: "daily" },
  ];
}

export function createSaveQuotaRules(config: UpstashConfig): QuotaRule[] {
  const limiter = limiterFactory(config, "taishoku:save");
  return [
    { limiter: limiter("ip-minute", Ratelimit.slidingWindow(10, "60 s"), false), scope: "ip", denial: "busy" },
    { limiter: limiter("ip-day", Ratelimit.fixedWindow(100, "1 d")), scope: "ip", denial: "daily" },
  ];
}

function expandIPv6(address: string): string[] {
  const [head = "", tail = ""] = address.split("::");
  const parse = (part: string) => (part ? part.split(":") : []);
  const left = parse(head);
  const right = parse(tail);
  const last = right.at(-1) ?? left.at(-1) ?? "";
  if (isIPv4(last)) {
    const octets = last.split(".").map(Number);
    const groups = [octets[0]! * 256 + octets[1]!, octets[2]! * 256 + octets[3]!].map((n) => n.toString(16));
    (right.length > 0 ? right : left).splice(-1, 1, ...groups);
  }
  const fill = address.includes("::") ? Array(8 - left.length - right.length).fill("0") : [];
  return [...left, ...fill, ...right].map((group) => group.toLowerCase().replace(/^0+(?=.)/, ""));
}

/**
 * One IPv6 client usually holds a whole /64, so per-IP limits key on that prefix.
 * IPv4 (including IPv4-mapped IPv6) keys on the full address.
 */
export function quotaIpKey(ip: string): string {
  const address = ip.split("%")[0] ?? ip;
  if (!isIPv6(address)) return ip;
  const groups = expandIPv6(address);
  const mapped = groups.slice(0, 5).every((group) => group === "0") && groups[5] === "ffff";
  if (mapped) {
    const [high = 0, low = 0] = groups.slice(6).map((group) => parseInt(group, 16));
    return [high >> 8, high & 255, low >> 8, low & 255].join(".");
  }
  return `${groups.slice(0, 4).join(":")}::/64`;
}

/**
 * Rules run in order and stop at the first denial, so a client already over its own
 * limit never spends the app-wide budget. Throws when Redis cannot answer.
 */
export async function takeConsultQuota(rules: readonly QuotaRule[], ip: string): Promise<QuotaVerdict> {
  const ipKey = quotaIpKey(ip);
  for (const rule of rules) {
    const result = await rule.limiter.limit(rule.scope === "ip" ? ipKey : APP_IDENTIFIER);
    if (result.reason === "timeout") throw new Error("quota timeout");
    if (!result.success) return rule.denial;
  }
  return "ok";
}

import { clientIp } from "@/lib/client-ip";
import {
  createSaveQuotaRules,
  readUpstashConfig,
  takeConsultQuota,
  type ConsultEnv,
  type QuotaRule,
  type UpstashConfig,
} from "@/lib/consult-quota";

export const SAVE_BUSY = "保存の回数が多すぎます。しばらくしてからもう一度お試しください";
export const SAVE_DAILY_LIMIT = "今日の保存の上限に達しました。明日もう一度お試しください";

export type SaveGuardDeps = {
  env: ConsultEnv;
  quotaRules: (config: UpstashConfig) => QuotaRule[];
};

let cached: { key: string; rules: QuotaRule[] } | null = null;

function cachedRules(config: UpstashConfig): QuotaRule[] {
  const key = JSON.stringify(config);
  if (cached?.key !== key) cached = { key, rules: createSaveQuotaRules(config) };
  return cached.rules;
}

/**
 * 保存を断る文言。断らないときは null。
 * 相談と違って1回の費用が小さいので、Redis が使えないときは保存を通す。
 */
export async function saveDenial(
  headers: Headers,
  deps: SaveGuardDeps = { env: process.env, quotaRules: cachedRules },
): Promise<string | null> {
  if (!deps.env.VERCEL_ENV?.trim()) return null;
  const config = readUpstashConfig(deps.env);
  if (!config) return null;
  try {
    const verdict = await takeConsultQuota(deps.quotaRules(config), clientIp(headers));
    if (verdict === "ok") return null;
    return verdict === "busy" ? SAVE_BUSY : SAVE_DAILY_LIMIT;
  } catch {
    return null;
  }
}

import { describe, expect, it } from "vitest";
import type { QuotaRule } from "./consult-quota";
import { SAVE_BUSY, SAVE_DAILY_LIMIT, saveDenial } from "./save-guard";

const env = { VERCEL_ENV: "production", KV_REST_API_URL: "https://redis.test", KV_REST_API_TOKEN: "t" };
const headers = new Headers({ "x-real-ip": "203.0.113.5" });

function deps(denial: QuotaRule["denial"], limit: QuotaRule["limiter"]["limit"], override = {}) {
  return { env: { ...env, ...override }, quotaRules: () => [{ limiter: { limit }, scope: "ip" as const, denial }] };
}

describe("saveDenial", () => {
  it("passes under the limit and refuses over it", async () => {
    const seen: string[] = [];
    const limit = (success: boolean) => async (id: string) => {
      seen.push(id);
      return { success };
    };
    expect(await saveDenial(headers, deps("busy", limit(true)))).toBeNull();
    expect(await saveDenial(headers, deps("busy", limit(false)))).toBe(SAVE_BUSY);
    expect(await saveDenial(headers, deps("daily", limit(false)))).toBe(SAVE_DAILY_LIMIT);
    expect(new Set(seen)).toEqual(new Set(["203.0.113.5"]));
  });

  it("still saves when Redis is down or not configured", async () => {
    const down = async () => {
      throw new Error("down");
    };
    expect(await saveDenial(headers, deps("busy", down))).toBeNull();
    const refuse = async () => ({ success: false });
    expect(await saveDenial(headers, deps("busy", refuse, { KV_REST_API_URL: "" }))).toBeNull();
    expect(await saveDenial(headers, deps("busy", refuse, { VERCEL_ENV: "" }))).toBeNull();
  });
});

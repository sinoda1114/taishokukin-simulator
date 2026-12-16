import { afterEach, describe, expect, it, vi } from "vitest";
import { createQuotaRules, readUpstashConfig, takeConsultQuota, type QuotaRule } from "@/lib/consult-quota";

afterEach(() => {
  vi.unstubAllGlobals();
});

function fakeRule(scope: QuotaRule["scope"], denial: QuotaRule["denial"], success: boolean, seen: string[]): QuotaRule {
  return {
    scope,
    denial,
    limiter: {
      limit: async (identifier) => {
        seen.push(`${scope}:${identifier}`);
        return { success };
      },
    },
  };
}

describe("readUpstashConfig", () => {
  it("prefers the Upstash names and falls back to the Vercel KV names", () => {
    expect(
      readUpstashConfig({
        UPSTASH_REDIS_REST_URL: "https://a.invalid",
        UPSTASH_REDIS_REST_TOKEN: "a",
        KV_REST_API_URL: "https://b.invalid",
        KV_REST_API_TOKEN: "b",
      }),
    ).toEqual({ url: "https://a.invalid", token: "a" });
    expect(
      readUpstashConfig({ KV_REST_API_URL: "https://b.invalid", KV_REST_API_TOKEN: "b" }),
    ).toEqual({ url: "https://b.invalid", token: "b" });
    expect(readUpstashConfig({ KV_REST_API_URL: "https://b.invalid" })).toBeNull();
  });
});

describe("takeConsultQuota", () => {
  it("stops at the first denial so a blocked client never spends the app-wide budget", async () => {
    const seen: string[] = [];
    const verdict = await takeConsultQuota(
      [fakeRule("ip", "busy", false, seen), fakeRule("app", "daily", true, seen)],
      "203.0.113.5",
    );
    expect(verdict).toBe("busy");
    expect(seen).toEqual(["ip:203.0.113.5"]);
  });

  it("checks the per-IP rules with the IP and the app rule with one shared key", async () => {
    const seen: string[] = [];
    const verdict = await takeConsultQuota(
      [fakeRule("ip", "busy", true, seen), fakeRule("ip", "daily", true, seen), fakeRule("app", "daily", false, seen)],
      "203.0.113.5",
    );
    expect(verdict).toBe("daily");
    expect(seen).toEqual(["ip:203.0.113.5", "ip:203.0.113.5", "app:all"]);
  });
});

describe("createQuotaRules", () => {
  it("keys every limit under taishoku: and rejects when Upstash answers with an error", async () => {
    const sent: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        expect(String(url).startsWith("https://example-upstash.invalid")).toBe(true);
        sent.push(String(init?.body));
        return new Response(JSON.stringify({ error: "ERR test outage" }), {
          status: 500,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );
    const rules = createQuotaRules({ url: "https://example-upstash.invalid", token: "test-token" });
    expect(rules.map((rule) => [rule.scope, rule.denial])).toEqual([
      ["ip", "busy"],
      ["ip", "daily"],
      ["app", "daily"],
    ]);
    await expect(takeConsultQuota(rules, "203.0.113.5")).rejects.toThrow();
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((body) => body.includes("taishoku:consult:ip-minute:203.0.113.5"))).toBe(true);
  });
});

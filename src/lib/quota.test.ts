import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createConsultQuotaRules,
  createSaveQuotaRules,
  quotaIpKey,
  readUpstashConfig,
  takeQuota,
  type QuotaRule,
} from "@/lib/quota";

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

describe("takeQuota", () => {
  it("stops at the first denial so a blocked client never spends the app-wide budget", async () => {
    const seen: string[] = [];
    const verdict = await takeQuota(
      [fakeRule("ip", "busy", false, seen), fakeRule("app", "daily", true, seen)],
      "203.0.113.5",
    );
    expect(verdict).toBe("busy");
    expect(seen).toEqual(["ip:203.0.113.5"]);
  });

  it("checks the per-IP rules with the IP and the app rule with one shared key", async () => {
    const seen: string[] = [];
    const verdict = await takeQuota(
      [fakeRule("ip", "busy", true, seen), fakeRule("ip", "daily", true, seen), fakeRule("app", "daily", false, seen)],
      "203.0.113.5",
    );
    expect(verdict).toBe("daily");
    expect(seen).toEqual(["ip:203.0.113.5", "ip:203.0.113.5", "app:all"]);
  });
});

describe("quotaIpKey", () => {
  it("keys IPv6 clients on their /64 and leaves IPv4 whole", () => {
    expect(quotaIpKey("203.0.113.5")).toBe("203.0.113.5");
    expect(quotaIpKey("2001:db8:abcd:12:1:2:3:4")).toBe("2001:db8:abcd:12::/64");
    expect(quotaIpKey("2001:0DB8:ABCD:0012:ffff::1")).toBe("2001:db8:abcd:12::/64");
    expect(quotaIpKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(quotaIpKey("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
    expect(quotaIpKey("::ffff:203.0.113.5")).toBe("203.0.113.5");
    expect(quotaIpKey("unknown")).toBe("unknown");
  });

  it("puts two addresses from one IPv6 /64 in the same per-IP bucket", async () => {
    const seen: string[] = [];
    const rules = [fakeRule("ip", "busy", true, seen), fakeRule("app", "daily", true, seen)];
    await takeQuota(rules, "2001:db8:abcd:12::a");
    await takeQuota(rules, "2001:db8:abcd:12:ffff:ffff:ffff:ffff");
    expect(seen).toEqual([
      "ip:2001:db8:abcd:12::/64",
      "app:all",
      "ip:2001:db8:abcd:12::/64",
      "app:all",
    ]);
  });
});

describe("createConsultQuotaRules", () => {
  it("keys every limit under taishoku: and rejects when Upstash answers with an error", async () => {
    const sent: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        expect(new URL(String(url)).host).toBe("example-upstash.invalid");
        sent.push(String(init?.body));
        return new Response(JSON.stringify({ error: "ERR test outage" }), {
          status: 500,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );
    const rules = createConsultQuotaRules({ url: "https://example-upstash.invalid", token: "test-token" });
    expect(rules.map((rule) => [rule.scope, rule.denial])).toEqual([
      ["ip", "busy"],
      ["ip", "daily"],
      ["app", "daily"],
    ]);
    await expect(takeQuota(rules, "203.0.113.5")).rejects.toThrow();
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((body) => body.includes("taishoku:consult:ip-minute:203.0.113.5"))).toBe(true);
  });
});

describe("createSaveQuotaRules", () => {
  it("counts saves apart from the consult limits", async () => {
    const sent: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        sent.push(String(init?.body));
        return new Response(JSON.stringify({ error: "ERR test outage" }), { status: 500 });
      }),
    );
    const rules = createSaveQuotaRules({ url: "https://example-upstash.invalid", token: "test-token" });
    expect(rules.map((rule) => [rule.scope, rule.denial])).toEqual([
      ["ip", "busy"],
      ["ip", "daily"],
    ]);
    await expect(takeQuota(rules, "203.0.113.5")).rejects.toThrow();
    expect(sent[0]).toContain("taishoku:save:ip-minute:203.0.113.5");
  });
});

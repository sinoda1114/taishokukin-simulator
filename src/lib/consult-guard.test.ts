import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CONSULT_BUSY,
  CONSULT_DAILY_LIMIT,
  CONSULT_UNAVAILABLE,
  CONSULT_VERIFY_FAILED,
} from "@/lib/consult-copy";
import { consultClientIp, guardConsult, type ConsultGuardDeps } from "@/lib/consult-guard";
import type { QuotaRule, UpstashConfig } from "@/lib/consult-quota";
import { TURNSTILE_FAIL_SECRET, TURNSTILE_PASS_SECRET, stubSiteverify } from "@/test/turnstile";

function rule(
  scope: QuotaRule["scope"],
  denial: QuotaRule["denial"],
  answer: { success: boolean; reason?: string } | Error,
  seen: string[],
): QuotaRule {
  return {
    scope,
    denial,
    limiter: {
      limit: async (identifier) => {
        seen.push(`${scope}:${identifier}`);
        if (answer instanceof Error) throw answer;
        return answer;
      },
    },
  };
}

const allow = { success: true };
const deny = { success: false };

function deps(env: Record<string, string>, rules: QuotaRule[] = []): ConsultGuardDeps & { configs: UpstashConfig[] } {
  const configs: UpstashConfig[] = [];
  return {
    env: env,
    configs,
    quotaRules: (config) => {
      configs.push(config);
      return rules;
    },
  };
}

const onVercel = {
  VERCEL_ENV: "production",
  TURNSTILE_SECRET_KEY: TURNSTILE_PASS_SECRET,
  UPSTASH_REDIS_REST_URL: "https://example-upstash.invalid",
  UPSTASH_REDIS_REST_TOKEN: "upstash-test-token",
};

const headers = new Headers({ "x-real-ip": "203.0.113.5" });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("guardConsult", () => {
  it("lets local dev through without Turnstile or Redis", async () => {
    const { calls } = stubSiteverify();
    const local = deps({});
    expect(await guardConsult({ turnstileToken: undefined, headers }, local)).toBeNull();
    expect(calls).toHaveLength(0);
    expect(local.configs).toHaveLength(0);
  });

  it("fails closed on Vercel when the Turnstile secret is missing", async () => {
    const { calls } = stubSiteverify();
    const { TURNSTILE_SECRET_KEY: _omit, ...env } = onVercel;
    const result = await guardConsult({ turnstileToken: "token", headers }, deps({ ...env, VERCEL_ENV: "preview" }));
    expect(result).toEqual({ status: 503, error: CONSULT_UNAVAILABLE });
    expect(calls).toHaveLength(0);
  });

  it("rejects a missing token before asking Cloudflare", async () => {
    const { calls } = stubSiteverify();
    const seen: string[] = [];
    const guard = deps(onVercel, [rule("app", "daily", allow, seen)]);
    const result = await guardConsult({ turnstileToken: undefined, headers }, guard);
    expect(result).toEqual({ status: 403, error: CONSULT_VERIFY_FAILED });
    expect(calls).toHaveLength(0);
    expect(seen).toEqual([]);
  });

  it("rejects a token Cloudflare refuses and never touches the quota", async () => {
    const { calls } = stubSiteverify();
    const seen: string[] = [];
    const guard = deps({ ...onVercel, TURNSTILE_SECRET_KEY: TURNSTILE_FAIL_SECRET }, [rule("ip", "busy", allow, seen)]);
    const result = await guardConsult({ turnstileToken: "XXXX.DUMMY.TOKEN.XXXX", headers }, guard);
    expect(result).toEqual({ status: 403, error: CONSULT_VERIFY_FAILED });
    expect(calls[0]?.get("response")).toBe("XXXX.DUMMY.TOKEN.XXXX");
    expect(calls[0]?.get("remoteip")).toBe("203.0.113.5");
    expect(seen).toEqual([]);
  });

  it("treats an unreachable siteverify as a failed check", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("network"))));
    const result = await guardConsult({ turnstileToken: "token", headers }, deps(onVercel));
    expect(result).toEqual({ status: 403, error: CONSULT_VERIFY_FAILED });
  });

  it("fails closed on Vercel when Upstash is not configured", async () => {
    stubSiteverify();
    const { UPSTASH_REDIS_REST_URL: _url, UPSTASH_REDIS_REST_TOKEN: _token, ...env } = onVercel;
    const result = await guardConsult({ turnstileToken: "token", headers }, deps(env));
    expect(result).toEqual({ status: 503, error: CONSULT_UNAVAILABLE });
  });

  it("accepts the Vercel KV names when the Upstash names are absent", async () => {
    stubSiteverify();
    const { UPSTASH_REDIS_REST_URL: _url, UPSTASH_REDIS_REST_TOKEN: _token, ...env } = onVercel;
    const seen: string[] = [];
    const guard = deps({ ...env, KV_REST_API_URL: "https://kv.invalid", KV_REST_API_TOKEN: "kv-token" }, [
      rule("ip", "busy", allow, seen),
      rule("app", "daily", allow, seen),
    ]);
    expect(await guardConsult({ turnstileToken: "token", headers }, guard)).toBeNull();
    expect(guard.configs).toEqual([{ url: "https://kv.invalid", token: "kv-token" }]);
    expect(seen).toEqual(["ip:203.0.113.5", "app:all"]);
  });

  it("maps the minute limit and the daily limits to different messages", async () => {
    stubSiteverify();
    const seen: string[] = [];
    const busy = await guardConsult(
      { turnstileToken: "token", headers },
      deps(onVercel, [rule("ip", "busy", deny, seen), rule("app", "daily", allow, seen)]),
    );
    expect(busy).toEqual({ status: 429, error: CONSULT_BUSY });
    expect(seen).toEqual(["ip:203.0.113.5"]);
    const daily = await guardConsult(
      { turnstileToken: "token", headers },
      deps(onVercel, [rule("ip", "busy", allow, []), rule("app", "daily", deny, [])]),
    );
    expect(daily).toEqual({ status: 429, error: CONSULT_DAILY_LIMIT });
  });

  it("refuses instead of allowing when Redis errors or times out", async () => {
    stubSiteverify();
    const failed = await guardConsult(
      { turnstileToken: "token", headers },
      deps(onVercel, [rule("ip", "busy", new Error("redis down"), [])]),
    );
    expect(failed).toEqual({ status: 503, error: CONSULT_UNAVAILABLE });
    const timedOut = await guardConsult(
      { turnstileToken: "token", headers },
      deps(onVercel, [rule("ip", "busy", { success: true, reason: "timeout" }, [])]),
    );
    expect(timedOut).toEqual({ status: 503, error: CONSULT_UNAVAILABLE });
  });
});

describe("consultClientIp", () => {
  it("prefers x-real-ip, then the first x-forwarded-for value, then one shared key", () => {
    expect(
      consultClientIp(new Headers({ "x-real-ip": " 203.0.113.5 ", "x-forwarded-for": "198.51.100.9" })),
    ).toBe("203.0.113.5");
    expect(consultClientIp(new Headers({ "x-forwarded-for": " 198.51.100.9 , 10.0.0.1" }))).toBe("198.51.100.9");
    expect(consultClientIp(new Headers())).toBe("unknown");
  });
});

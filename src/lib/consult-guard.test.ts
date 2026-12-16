import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CONSULT_BUSY,
  CONSULT_CHECK_REQUIRED,
  CONSULT_DAILY_LIMIT,
  CONSULT_UNAVAILABLE,
  CONSULT_VERIFY_FAILED,
} from "@/lib/consult-copy";
import { consultClientIp, guardConsult, type ConsultGuardDeps } from "@/lib/consult-guard";
import type { QuotaRule, UpstashConfig } from "@/lib/consult-quota";
import { passPayload, signPassCookie } from "@/test/consult-pass";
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
    expect(await guardConsult({ turnstileToken: undefined, headers }, local)).toEqual({ denial: null, issuedPass: null });
    expect(calls).toHaveLength(0);
    expect(local.configs).toHaveLength(0);
  });

  it("fails closed on Vercel when the Turnstile secret is missing", async () => {
    const { calls } = stubSiteverify();
    const { TURNSTILE_SECRET_KEY: _omit, ...env } = onVercel;
    const result = await guardConsult({ turnstileToken: "token", headers }, deps({ ...env, VERCEL_ENV: "preview" }));
    expect(result.denial).toEqual({ status: 503, error: CONSULT_UNAVAILABLE });
    expect(calls).toHaveLength(0);
  });

  it("asks for Turnstile when there is neither a token nor a pass, before asking Cloudflare", async () => {
    const { calls } = stubSiteverify();
    const seen: string[] = [];
    const guard = deps(onVercel, [rule("app", "daily", allow, seen)]);
    const result = await guardConsult({ turnstileToken: undefined, headers }, guard);
    expect(result.denial).toEqual({ status: 403, error: CONSULT_CHECK_REQUIRED, code: "turnstile_required" });
    expect(calls).toHaveLength(0);
    expect(seen).toEqual([]);
  });

  it("rejects a token Cloudflare refuses and never touches the quota", async () => {
    const { calls } = stubSiteverify();
    const seen: string[] = [];
    const guard = deps({ ...onVercel, TURNSTILE_SECRET_KEY: TURNSTILE_FAIL_SECRET }, [rule("ip", "busy", allow, seen)]);
    const result = await guardConsult({ turnstileToken: "XXXX.DUMMY.TOKEN.XXXX", headers }, guard);
    expect(result.denial).toEqual({ status: 403, error: CONSULT_VERIFY_FAILED });
    expect(calls[0]?.get("response")).toBe("XXXX.DUMMY.TOKEN.XXXX");
    expect(calls[0]?.get("remoteip")).toBe("203.0.113.5");
    expect(seen).toEqual([]);
  });

  it("treats an unreachable siteverify as a failed check", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("network"))));
    const result = await guardConsult({ turnstileToken: "token", headers }, deps(onVercel));
    expect(result.denial).toEqual({ status: 403, error: CONSULT_VERIFY_FAILED });
  });

  it("fails closed on Vercel when Upstash is not configured", async () => {
    stubSiteverify();
    const { UPSTASH_REDIS_REST_URL: _url, UPSTASH_REDIS_REST_TOKEN: _token, ...env } = onVercel;
    const result = await guardConsult({ turnstileToken: "token", headers }, deps(env));
    expect(result.denial).toEqual({ status: 503, error: CONSULT_UNAVAILABLE });
  });

  it("accepts the Vercel KV names when the Upstash names are absent", async () => {
    stubSiteverify();
    const { UPSTASH_REDIS_REST_URL: _url, UPSTASH_REDIS_REST_TOKEN: _token, ...env } = onVercel;
    const seen: string[] = [];
    const guard = deps({ ...env, KV_REST_API_URL: "https://kv.invalid", KV_REST_API_TOKEN: "kv-token" }, [
      rule("ip", "busy", allow, seen),
      rule("app", "daily", allow, seen),
    ]);
    expect((await guardConsult({ turnstileToken: "token", headers }, guard)).denial).toBeNull();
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
    expect(busy.denial).toEqual({ status: 429, error: CONSULT_BUSY });
    expect(seen).toEqual(["ip:203.0.113.5"]);
    const daily = await guardConsult(
      { turnstileToken: "token", headers },
      deps(onVercel, [rule("ip", "busy", allow, []), rule("app", "daily", deny, [])]),
    );
    expect(daily.denial).toEqual({ status: 429, error: CONSULT_DAILY_LIMIT });
  });

  it("refuses instead of allowing when Redis errors or times out", async () => {
    stubSiteverify();
    const failed = await guardConsult(
      { turnstileToken: "token", headers },
      deps(onVercel, [rule("ip", "busy", new Error("redis down"), [])]),
    );
    expect(failed.denial).toEqual({ status: 503, error: CONSULT_UNAVAILABLE });
    const timedOut = await guardConsult(
      { turnstileToken: "token", headers },
      deps(onVercel, [rule("ip", "busy", { success: true, reason: "timeout" }, [])]),
    );
    expect(timedOut.denial).toEqual({ status: 503, error: CONSULT_UNAVAILABLE });
  });
});

function withPass(value: string, ip = "203.0.113.5"): Headers {
  return new Headers({ "x-real-ip": ip, cookie: `theme=dark; taishoku_pass=${value}` });
}

describe("guardConsult pass cookie", () => {
  it("issues a pass on a Turnstile success, then skips siteverify but not the quota on the next request", async () => {
    const { calls } = stubSiteverify();
    const seen: string[] = [];
    const guard = deps(onVercel, [rule("ip", "busy", allow, seen), rule("app", "daily", allow, seen)]);
    const first = await guardConsult({ turnstileToken: "token", headers }, guard);
    expect(first.denial).toBeNull();
    expect(first.issuedPass).toMatch(/^[\w-]+\.[\w-]+$/);
    expect(calls).toHaveLength(1);

    const second = await guardConsult({ turnstileToken: undefined, headers: withPass(first.issuedPass ?? "") }, guard);
    expect(second).toEqual({ denial: null, issuedPass: null });
    expect(calls).toHaveLength(1);
    expect(seen).toEqual(["ip:203.0.113.5", "app:all", "ip:203.0.113.5", "app:all"]);
  });

  it("accepts a pass signed to the spec without calling Cloudflare", async () => {
    const { fetchMock } = stubSiteverify();
    const cookie = await signPassCookie(TURNSTILE_PASS_SECRET, passPayload(600));
    const result = await guardConsult({ turnstileToken: undefined, headers: withPass(cookie) }, deps(onVercel));
    expect(result).toEqual({ denial: null, issuedPass: null });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("still applies the rate limit to a request with a valid pass", async () => {
    const { fetchMock } = stubSiteverify();
    const cookie = await signPassCookie(TURNSTILE_PASS_SECRET, passPayload(600));
    const busy = await guardConsult(
      { turnstileToken: undefined, headers: withPass(cookie) },
      deps(onVercel, [rule("ip", "busy", deny, []), rule("app", "daily", allow, [])]),
    );
    expect(busy).toEqual({ denial: { status: 429, error: CONSULT_BUSY }, issuedPass: null });
    const daily = await guardConsult(
      { turnstileToken: undefined, headers: withPass(cookie) },
      deps(onVercel, [rule("ip", "busy", allow, []), rule("app", "daily", deny, [])]),
    );
    expect(daily.denial).toEqual({ status: 429, error: CONSULT_DAILY_LIMIT });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  const rejected: [string, () => Promise<string>][] = [
    ["expired", () => signPassCookie(TURNSTILE_PASS_SECRET, passPayload(-1))],
    ["signed for another app", () => signPassCookie(TURNSTILE_PASS_SECRET, passPayload(600), "nisa")],
    ["signed with another secret", () => signPassCookie(TURNSTILE_FAIL_SECRET, passPayload(600))],
    ["a different version", () => signPassCookie(TURNSTILE_PASS_SECRET, passPayload(600, { v: 2 }))],
    ["missing its nonce", () => signPassCookie(TURNSTILE_PASS_SECRET, passPayload(600, { n: undefined }))],
    ["missing its client", () => signPassCookie(TURNSTILE_PASS_SECRET, passPayload(600, { ip: undefined }))],
    [
      "tampered",
      async () => {
        const [, signature] = (await signPassCookie(TURNSTILE_PASS_SECRET, passPayload(600))).split(".");
        const body = Buffer.from(JSON.stringify(passPayload(86_400))).toString("base64url");
        return `${body}.${signature}`;
      },
    ],
    ["malformed", async () => "not-a-pass"],
    ["empty", async () => ""],
    ["three parts", async () => `${await signPassCookie(TURNSTILE_PASS_SECRET, passPayload(600))}.extra`],
  ];

  it.each(rejected)("falls back to Turnstile when the pass is %s", async (_label, make) => {
    const { calls } = stubSiteverify();
    const seen: string[] = [];
    const cookie = await make();
    const guard = deps(onVercel, [rule("ip", "busy", allow, seen), rule("app", "daily", allow, seen)]);

    const withoutToken = await guardConsult({ turnstileToken: undefined, headers: withPass(cookie) }, guard);
    expect(withoutToken).toEqual({
      denial: { status: 403, error: CONSULT_CHECK_REQUIRED, code: "turnstile_required" },
      issuedPass: null,
    });
    expect(calls).toHaveLength(0);
    expect(seen).toEqual([]);

    const withToken = await guardConsult({ turnstileToken: "token", headers: withPass(cookie) }, guard);
    expect(withToken.denial).toBeNull();
    expect(withToken.issuedPass).not.toBeNull();
    expect(calls).toHaveLength(1);
  });

  it("refuses a pass replayed from another IP and asks for Turnstile again", async () => {
    const { calls } = stubSiteverify();
    const guard = deps(onVercel);
    const issued = await guardConsult({ turnstileToken: "token", headers }, guard);
    const replayed = await guardConsult(
      { turnstileToken: undefined, headers: withPass(issued.issuedPass ?? "", "198.51.100.7") },
      guard,
    );
    expect(replayed.denial).toEqual({ status: 403, error: CONSULT_CHECK_REQUIRED, code: "turnstile_required" });
    expect(calls).toHaveLength(1);
  });

  it("binds an IPv6 pass to its /64, like the per-IP rate limit", async () => {
    const { fetchMock } = stubSiteverify();
    const guard = deps(onVercel);
    const issued = await guardConsult(
      { turnstileToken: "token", headers: new Headers({ "x-real-ip": "2001:db8:1:2::10" }) },
      guard,
    );
    const pass = issued.issuedPass ?? "";
    const sameNetwork = await guardConsult({ turnstileToken: undefined, headers: withPass(pass, "2001:db8:1:2:ffff::1") }, guard);
    expect(sameNetwork.denial).toBeNull();
    const otherNetwork = await guardConsult({ turnstileToken: undefined, headers: withPass(pass, "2001:db8:1:3::10") }, guard);
    expect(otherNetwork.denial?.code).toBe("turnstile_required");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("issues a pass when Turnstile passes even if the quota then refuses", async () => {
    stubSiteverify();
    const result = await guardConsult({ turnstileToken: "token", headers }, deps(onVercel, [rule("ip", "busy", deny, [])]));
    expect(result.denial).toEqual({ status: 429, error: CONSULT_BUSY });
    expect(result.issuedPass).not.toBeNull();
  });

  it("issues no pass when Cloudflare refuses the token", async () => {
    stubSiteverify();
    const result = await guardConsult(
      { turnstileToken: "token", headers },
      deps({ ...onVercel, TURNSTILE_SECRET_KEY: TURNSTILE_FAIL_SECRET }),
    );
    expect(result).toEqual({ denial: { status: 403, error: CONSULT_VERIFY_FAILED }, issuedPass: null });
  });

  it("fails closed with 503 when the Turnstile secret is missing, even with a pass", async () => {
    const cookie = await signPassCookie(TURNSTILE_PASS_SECRET, passPayload(600));
    const { TURNSTILE_SECRET_KEY: _omit, ...env } = onVercel;
    const result = await guardConsult({ turnstileToken: undefined, headers: withPass(cookie) }, deps(env));
    expect(result).toEqual({ denial: { status: 503, error: CONSULT_UNAVAILABLE }, issuedPass: null });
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

import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/consult/route";
import { CONSULT_CHECK_REQUIRED, CONSULT_FAILED, CONSULT_UNAVAILABLE, CONSULT_VERIFY_FAILED } from "@/lib/consult-copy";
import { passPayload, signPassCookie } from "@/test/consult-pass";
import { TURNSTILE_FAIL_SECRET, TURNSTILE_PASS_SECRET, stubSiteverify } from "@/test/turnstile";
import {
  TEST_ACCESS_TOKEN,
  TEST_OIDC_TOKEN,
  VERTEX_TEST_ENV,
  VERTEX_URL,
  jsonResponse,
  stubTokenExchange,
  stubVertexEnv,
  vertexReply,
} from "@/test/vertex";

vi.mock("@vercel/oidc", async () => {
  const { TEST_OIDC_TOKEN: token } = await import("@/test/vertex");
  return { getVercelOidcToken: async () => token };
});

vi.mock("google-auth-library", async () => {
  const { fakeExternalAccountClient } = await import("@/test/vertex");
  return { ExternalAccountClient: { fromJSON: fakeExternalAccountClient } };
});

beforeEach(() => {
  stubTokenExchange();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function silenceErrors() {
  return vi.spyOn(console, "error").mockImplementation(() => {});
}

function request(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request("http://127.0.0.1/api/consult", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function stubReply() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => vertexReply("画面の合計税額を説明します。")),
  );
}

/** Answers an Upstash REST pipeline with [remaining, effectiveLimit] for each limiter script, read as "allowed". */
function upstashAllow(init?: RequestInit): Response {
  const commands = JSON.parse(String(init?.body)) as unknown[];
  return new Response(JSON.stringify(commands.map(() => ({ result: [5, 8] }))), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

const validBody = {
  summary: "合計税額: 1,861,869円",
  messages: [{ role: "user", text: "この数字は何ですか" }],
};

describe("POST /api/consult", () => {
  it("does not record the conversation", () => {
    const source = readFileSync(new URL("./route.ts", import.meta.url), "utf8");
    expect(source).not.toContain("logUsage");
    expect(source).not.toContain("usage_events");
    expect(source).not.toContain("NEXT_PUBLIC_");
  });

  it("returns the unset message without a stack when the Vertex env is missing", async () => {
    stubVertexEnv();
    vi.stubEnv("GCP_SERVICE_ACCOUNT_EMAIL", "");
    const error = silenceErrors();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await POST(request(validBody));
    const body = (await response.json()) as { error?: string; stack?: string };
    expect(response.status).toBe(503);
    expect(body).toEqual({ error: CONSULT_UNAVAILABLE });
    expect(JSON.stringify(body)).not.toContain("stack");
    expect(JSON.stringify(body)).not.toContain("GCP_");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(JSON.stringify(error.mock.calls)).toContain("GCP_SERVICE_ACCOUNT_EMAIL");
  });

  it("exchanges the Vercel OIDC token for a service account token and calls Vertex AI with it", async () => {
    stubVertexEnv();
    const exchange = stubTokenExchange();
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        return vertexReply("画面の合計税額を説明します。");
      }),
    );
    const response = await POST(request(validBody));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ reply: "画面の合計税額を説明します。" });

    expect(exchange).toHaveBeenCalledTimes(1);
    const [subjectToken, options] = exchange.mock.calls[0] ?? [];
    expect(subjectToken).toBe(TEST_OIDC_TOKEN);
    expect(options).toMatchObject({
      type: "external_account",
      audience: `//iam.googleapis.com/projects/${VERTEX_TEST_ENV.GCP_PROJECT_NUMBER}/locations/global/workloadIdentityPools/vercel/providers/vercel`,
      subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
      token_url: "https://sts.googleapis.com/v1/token",
      service_account_impersonation_url: `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${VERTEX_TEST_ENV.GCP_SERVICE_ACCOUNT_EMAIL}:generateAccessToken`,
    });

    expect(calls.map((call) => call.url)).toEqual([VERTEX_URL]);
    const vertex = calls[0];
    expect(new Headers(vertex?.init?.headers).get("authorization")).toBe(`Bearer ${TEST_ACCESS_TOKEN}`);
    const sent = JSON.parse(String(vertex?.init?.body)) as {
      systemInstruction: { parts: { text: string }[] };
      contents: { parts: { text: string }[] }[];
      generationConfig: { maxOutputTokens: number };
    };
    expect(sent.systemInstruction.parts[0]?.text).toContain("計算し直してはいけません");
    expect(sent.contents[0]?.parts[0]?.text).toContain("合計税額: 1,861,869円");
    expect(sent.generationConfig.maxOutputTokens).toBe(2048);
    expect(sent).not.toHaveProperty("store");
  });

  it("hides a Vertex AI failure from the user and logs its status without tokens or user text", async () => {
    stubVertexEnv();
    const error = silenceErrors();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          { error: { code: 403, status: "PERMISSION_DENIED", message: "Permission 'aiplatform.endpoints.predict' denied" } },
          403,
        ),
      ),
    );
    const response = await POST(request(validBody));
    const body = (await response.json()) as { error?: string };
    expect(response.status).toBe(502);
    expect(body).toEqual({ error: CONSULT_FAILED });
    expect(error).toHaveBeenCalledWith("consult: Vertex AI generateContent failed", {
      status: 403,
      googleStatus: "PERMISSION_DENIED",
      googleMessage: "Permission 'aiplatform.endpoints.predict' denied",
    });
    const logged = JSON.stringify(error.mock.calls);
    expect(logged).not.toContain(TEST_ACCESS_TOKEN);
    expect(logged).not.toContain(TEST_OIDC_TOKEN);
    expect(logged).not.toContain("この数字は何ですか");
  });

  it("keeps the user's words out of the log when Google echoes them back", async () => {
    stubVertexEnv();
    const error = silenceErrors();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          { error: { code: 400, status: "INVALID_ARGUMENT", message: "Blocked input: この数字は何ですか (合計税額: 1,861,869円)" } },
          400,
        ),
      ),
    );
    const response = await POST(request(validBody));
    expect(response.status).toBe(502);
    const logged = JSON.stringify(error.mock.calls);
    expect(logged).toContain("INVALID_ARGUMENT");
    expect(logged).toContain("Blocked input");
    expect(logged).not.toContain("この数字は何ですか");
    expect(logged).not.toContain("合計税額");
    expect(logged).not.toContain("1,861,869");
  });

  it("gives up on a token exchange that never answers", async () => {
    vi.useFakeTimers();
    try {
      stubVertexEnv();
      const error = silenceErrors();
      stubTokenExchange(() => new Promise<string>(() => {}));
      const vertex = vi.fn(async () => vertexReply("届かない"));
      vi.stubGlobal("fetch", vertex);
      const pending = POST(request(validBody));
      await vi.advanceTimersByTimeAsync(10_000);
      const response = await pending;
      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({ error: CONSULT_FAILED });
      expect(vertex).not.toHaveBeenCalled();
      expect(JSON.stringify(error.mock.calls)).toContain("timed out");
    } finally {
      vi.useRealTimers();
    }
  });

  it("hides a failed token exchange from the user and logs it without the OIDC token", async () => {
    stubVertexEnv();
    const error = silenceErrors();
    stubTokenExchange(async (subjectToken) => {
      throw Object.assign(new Error(`Error code invalid_grant: The given credential is rejected: ${subjectToken}`), {
        status: 400,
      });
    });
    const vertex = vi.fn(async () => vertexReply("届かない"));
    vi.stubGlobal("fetch", vertex);
    const response = await POST(request(validBody));
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: CONSULT_FAILED });
    expect(vertex).not.toHaveBeenCalled();
    expect(error.mock.calls[0]?.[0]).toBe("consult: Vertex AI auth failed");
    const logged = JSON.stringify(error.mock.calls);
    expect(logged).toContain("invalid_grant");
    expect(logged).toContain('"status":400');
    expect(logged).not.toContain(TEST_OIDC_TOKEN);
  });

  it("hides a non-JSON upstream error page", async () => {
    stubVertexEnv();
    silenceErrors();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Error: boom\n    at secret stack", { status: 500 })),
    );
    const response = await POST(request(validBody));
    const body = (await response.json()) as { error?: string };
    expect(response.status).toBe(502);
    expect(body).toEqual({ error: CONSULT_FAILED });
    expect(JSON.stringify(body)).not.toContain("stack");
  });

  it("refuses on Vercel before Gemini when the Turnstile check fails", async () => {
    stubVertexEnv();
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("TURNSTILE_SECRET_KEY", TURNSTILE_FAIL_SECRET);
    const gemini = vi.fn(async () => new Response("{}"));
    const { calls } = stubSiteverify(gemini);
    const response = await POST(request({ ...validBody, turnstileToken: "XXXX.DUMMY.TOKEN.XXXX" }));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: CONSULT_VERIFY_FAILED });
    expect(calls).toHaveLength(1);
    expect(gemini).not.toHaveBeenCalled();
  });

  it("fails closed on Vercel when Turnstile is not configured", async () => {
    stubVertexEnv();
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "");
    const gemini = vi.fn(async () => new Response("{}"));
    stubSiteverify(gemini);
    const response = await POST(request({ ...validBody, turnstileToken: "token" }));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: CONSULT_UNAVAILABLE });
    expect(gemini).not.toHaveBeenCalled();
  });

  it("fails closed on Vercel when the durable rate limit cannot answer", async () => {
    stubVertexEnv();
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("TURNSTILE_SECRET_KEY", TURNSTILE_PASS_SECRET);
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://route-test-upstash.invalid");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "upstash-test-token");
    const other = vi.fn(async (url: string) => {
      if (new URL(url).host === "route-test-upstash.invalid") {
        return new Response(JSON.stringify({ error: "ERR outage" }), { status: 500 });
      }
      return new Response("{}");
    });
    stubSiteverify(other);
    const response = await POST(request({ ...validBody, turnstileToken: "token" }, { "x-real-ip": "203.0.113.10" }));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: CONSULT_UNAVAILABLE });
    expect(other.mock.calls.every(([url]) => new URL(url).host === "route-test-upstash.invalid")).toBe(true);
  });

  it("rejects an invalid body on Vercel before Turnstile or any quota", async () => {
    stubVertexEnv();
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("TURNSTILE_SECRET_KEY", TURNSTILE_PASS_SECRET);
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://route-test-upstash.invalid");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "upstash-test-token");
    const other = vi.fn(async () => new Response("{}"));
    const { calls } = stubSiteverify(other);
    const response = await POST(request({ summary: "", messages: [], turnstileToken: "token" }));
    expect(response.status).toBe(400);
    expect(calls).toHaveLength(0);
    expect(other).not.toHaveBeenCalled();
  });

  it("skips Turnstile and the rate limit off Vercel", async () => {
    stubVertexEnv();
    vi.stubEnv("VERCEL_ENV", "");
    stubReply();
    for (let index = 0; index < 10; index += 1) {
      const response = await POST(request(validBody, { "x-real-ip": "203.0.113.10" }));
      expect(response.status).toBe(200);
    }
  });

  it("sets an HttpOnly pass cookie after Turnstile passes, then answers the next message without Turnstile", async () => {
    stubVertexEnv();
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("TURNSTILE_SECRET_KEY", TURNSTILE_PASS_SECRET);
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://route-test-upstash.invalid");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "upstash-test-token");
    const other = vi.fn(async (url: string, init?: RequestInit) => {
      if (new URL(url).host === "route-test-upstash.invalid") return upstashAllow(init);
      return vertexReply("画面の合計税額を説明します。");
    });
    const { calls } = stubSiteverify(other);
    const upstashCalls = () => other.mock.calls.filter(([url]) => new URL(url).host === "route-test-upstash.invalid").length;

    const first = await POST(request({ ...validBody, turnstileToken: "token" }, { "x-real-ip": "203.0.113.20" }));
    expect(first.status).toBe(200);
    const setCookie = first.headers.get("set-cookie") ?? "";
    const attributes = setCookie.split(";").map((part) => part.trim().toLowerCase());
    expect(setCookie).toMatch(/^taishoku_pass=[\w-]+\.[\w-]+;/);
    expect(attributes).toEqual(
      expect.arrayContaining(["path=/api/consult", "max-age=1800", "httponly", "secure", "samesite=strict"]),
    );
    expect(calls).toHaveLength(1);
    const quotaChecksAfterFirst = upstashCalls();
    expect(quotaChecksAfterFirst).toBeGreaterThan(0);

    const cookie = setCookie.split(";")[0] ?? "";
    const second = await POST(request(validBody, { "x-real-ip": "203.0.113.20", cookie }));
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ reply: "画面の合計税額を説明します。" });
    expect(second.headers.get("set-cookie")).toBeNull();
    expect(calls).toHaveLength(1);
    expect(upstashCalls()).toBeGreaterThan(quotaChecksAfterFirst);
  });

  it("asks the client to show Turnstile again when the pass has expired", async () => {
    stubVertexEnv();
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("TURNSTILE_SECRET_KEY", TURNSTILE_PASS_SECRET);
    const gemini = vi.fn(async () => new Response("{}"));
    const { calls } = stubSiteverify(gemini);
    const expired = await signPassCookie(TURNSTILE_PASS_SECRET, passPayload(-1));
    const response = await POST(request(validBody, { cookie: `taishoku_pass=${expired}` }));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: CONSULT_CHECK_REQUIRED, code: "turnstile_required" });
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(calls).toHaveLength(0);
    expect(gemini).not.toHaveBeenCalled();
  });

  it("rejects a body that is not the screen summary", async () => {
    const response = await POST(request({ summary: "", messages: [] }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "入力が不正です" });
  });
});

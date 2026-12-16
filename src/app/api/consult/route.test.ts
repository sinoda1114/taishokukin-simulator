import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/consult/route";
import { CONSULT_FAILED, CONSULT_UNAVAILABLE, CONSULT_VERIFY_FAILED } from "@/lib/consult-copy";
import { TURNSTILE_FAIL_SECRET, TURNSTILE_PASS_SECRET, stubSiteverify } from "@/test/turnstile";

const savedKey = process.env.GEMINI_API_KEY;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (savedKey === undefined) delete process.env.GEMINI_API_KEY;
  else process.env.GEMINI_API_KEY = savedKey;
});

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
    vi.fn(async (url: string) => {
      if (String(url).includes("?") || String(url).includes("key=")) {
        throw new Error("key leaked into url");
      }
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "画面の合計税額を説明します。" }] } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }),
  );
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

  it("returns the unset message without a stack when the key is missing", async () => {
    delete process.env.GEMINI_API_KEY;
    const response = await POST(request(validBody));
    const body = (await response.json()) as { error?: string; stack?: string };
    expect(response.status).toBe(503);
    expect(body).toEqual({ error: CONSULT_UNAVAILABLE });
    expect(JSON.stringify(body)).not.toContain("stack");
    expect(JSON.stringify(body)).not.toContain("GEMINI_API_KEY");
  });

  it("calls Gemini with the key in a header and returns the reply", async () => {
    process.env.GEMINI_API_KEY = "test-only";
    let calledUrl = "";
    let calledInit: RequestInit | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calledUrl = url;
        calledInit = init;
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: "画面の合計税額を説明します。" }] } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }),
    );
    const response = await POST(request(validBody));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ reply: "画面の合計税額を説明します。" });
    expect(calledUrl).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent",
    );
    expect(calledUrl).not.toContain("?");
    expect(calledUrl).not.toContain("key=");
    expect(calledUrl).not.toContain("test-only");
    const headers = new Headers(calledInit?.headers);
    expect(headers.get("x-goog-api-key")).toBe("test-only");
    const sent = JSON.parse(String(calledInit?.body)) as {
      systemInstruction: { parts: { text: string }[] };
      contents: { parts: { text: string }[] }[];
    };
    expect(sent.systemInstruction.parts[0]?.text).toContain("計算し直してはいけません");
    expect(sent.contents[0]?.parts[0]?.text).toContain("合計税額: 1,861,869円");
  });

  it("hides upstream failures", async () => {
    process.env.GEMINI_API_KEY = "test-only";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Error: boom\n    at secret stack\ntest-only", { status: 500 })),
    );
    const response = await POST(request(validBody));
    const body = (await response.json()) as { error?: string };
    expect(response.status).toBe(502);
    expect(body).toEqual({ error: CONSULT_FAILED });
    expect(JSON.stringify(body)).not.toContain("stack");
    expect(JSON.stringify(body)).not.toContain("test-only");
  });

  it("refuses on Vercel before Gemini when the Turnstile check fails", async () => {
    process.env.GEMINI_API_KEY = "test-only";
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
    process.env.GEMINI_API_KEY = "test-only";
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
    process.env.GEMINI_API_KEY = "test-only";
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
    process.env.GEMINI_API_KEY = "test-only";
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
    process.env.GEMINI_API_KEY = "test-only";
    vi.stubEnv("VERCEL_ENV", "");
    stubReply();
    for (let index = 0; index < 10; index += 1) {
      const response = await POST(request(validBody, { "x-real-ip": "203.0.113.10" }));
      expect(response.status).toBe(200);
    }
  });

  it("rejects a body that is not the screen summary", async () => {
    delete process.env.GEMINI_API_KEY;
    const response = await POST(request({ summary: "", messages: [] }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "入力が不正です" });
  });
});

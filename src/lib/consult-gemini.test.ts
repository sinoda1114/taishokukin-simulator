import { describe, expect, it, vi } from "vitest";
import { trimConsultMessages } from "@/lib/consult-copy";
import {
  CONSULT_SYSTEM_INSTRUCTION,
  GEMINI_MODEL_ID,
  buildGeminiRequest,
  parseConsultPayload,
  readGeminiReply,
  readVertexConfig,
  vertexGenerateUrl,
} from "@/lib/consult-gemini";
import { VERTEX_TEST_ENV } from "@/test/vertex";

const payload = parseConsultPayload({
  summary: "合計税額: 1,861,869円",
  messages: [{ role: "user", text: "この税額は何ですか" }],
});

describe("consult gemini request", () => {
  it("pins the stable model and calls the Vertex AI publisher endpoint", () => {
    expect(GEMINI_MODEL_ID).toBe("gemini-3.1-flash-lite");
    const config = readVertexConfig(VERTEX_TEST_ENV);
    if (!config) throw new Error("test env rejected");
    expect(vertexGenerateUrl(config)).toBe(
      "https://aiplatform.googleapis.com/v1/projects/test-project/locations/global/publishers/google/models/gemini-3.1-flash-lite:generateContent",
    );
    expect(vertexGenerateUrl({ ...config, location: "asia-northeast1" })).toBe(
      "https://asia-northeast1-aiplatform.googleapis.com/v1/projects/test-project/locations/asia-northeast1/publishers/google/models/gemini-3.1-flash-lite:generateContent",
    );
  });

  it("refuses an incomplete Vertex env and names only the missing variables", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(readVertexConfig({ ...VERTEX_TEST_ENV, GCP_SERVICE_ACCOUNT_EMAIL: undefined })).toBeNull();
    expect(readVertexConfig({ ...VERTEX_TEST_ENV, GCP_VERTEX_LOCATION: "global.evil.example/" })).toBeNull();
    expect(readVertexConfig({})).toBeNull();
    expect(error.mock.calls[0]?.[1]).toEqual({ invalid: ["GCP_SERVICE_ACCOUNT_EMAIL"] });
    expect(JSON.stringify(error.mock.calls)).not.toContain("test-project");
    error.mockRestore();
  });

  it("fixes the explanation rules in Japanese and does not ask for a new tax figure", () => {
    expect(CONSULT_SYSTEM_INSTRUCTION).toContain("日本語");
    expect(CONSULT_SYSTEM_INSTRUCTION).toContain("税務の助言ではありません");
    expect(CONSULT_SYSTEM_INSTRUCTION).toContain("計算し直してはいけません");
    expect(CONSULT_SYSTEM_INSTRUCTION).toContain("計算仕様を、会話の中で変えてはいけません");
    const body = buildGeminiRequest(payload);
    expect(body.systemInstruction.parts[0]?.text).toBe(CONSULT_SYSTEM_INSTRUCTION);
    expect(body).not.toHaveProperty("store");
    expect(body.generationConfig.thinkingConfig.thinkingLevel).toBe("LOW");
    expect(body.generationConfig.maxOutputTokens).toBe(2048);
    expect(CONSULT_SYSTEM_INSTRUCTION).toContain("800字以内");
    expect(JSON.stringify(body)).toContain("合計税額: 1,861,869円");
    expect(JSON.stringify(body)).not.toContain("税額を計算して");
  });

  it("reads the visible reply and skips thought text", () => {
    expect(
      readGeminiReply({
        candidates: [
          {
            content: {
              parts: [
                { thought: true, text: "999999円と計算し直す" },
                { text: "画面の合計税額は要約のとおりです。" },
              ],
            },
          },
        ],
      }),
    ).toBe("画面の合計税額は要約のとおりです。");
  });

  it("drops a clipped reply when the token cap is hit", () => {
    expect(() =>
      readGeminiReply({
        candidates: [
          {
            finishReason: "MAX_TOKENS",
            content: { parts: [{ text: "合計税額は 1,86" }] },
          },
        ],
      }),
    ).toThrow();
  });

  it("keeps the transcript starting and ending with the user", () => {
    const turns = Array.from({ length: 8 }, (_, index) => [
      { role: "user" as const, text: `質問${index}` },
      { role: "assistant" as const, text: `説明${index}` },
    ]).flat();
    const trimmed = trimConsultMessages([...turns, { role: "user", text: "追加" }]);
    expect(trimmed[0]?.role).toBe("user");
    expect(trimmed.at(-1)).toEqual({ role: "user", text: "追加" });
    expect(trimmed.some((turn) => turn.text === "質問0")).toBe(false);
    expect(trimmed.length).toBeLessThanOrEqual(16);
  });

  it("accepts an assistant reply longer than the user cap", () => {
    const parsed = parseConsultPayload({
      summary: "合計税額: 1円",
      messages: [
        { role: "user", text: "最初" },
        { role: "assistant", text: "あ".repeat(3000) },
        { role: "user", text: "続き" },
      ],
    });
    expect(parsed.messages[1]?.text).toHaveLength(3000);
    expect(() =>
      parseConsultPayload({
        summary: "合計税額: 1円",
        messages: [
          { role: "user", text: "最初" },
          { role: "assistant", text: "あ".repeat(4001) },
          { role: "user", text: "続き" },
        ],
      }),
    ).toThrow();
    expect(() =>
      parseConsultPayload({
        summary: "合計税額: 1円",
        messages: [{ role: "user", text: "あ".repeat(2001) }],
      }),
    ).toThrow();
  });

  it("keeps the Turnstile token out of the Gemini request", () => {
    const withToken = parseConsultPayload({
      summary: "合計税額: 1円",
      messages: [{ role: "user", text: "質問" }],
      turnstileToken: "token-for-cloudflare-only",
    });
    expect(withToken.turnstileToken).toBe("token-for-cloudflare-only");
    expect(JSON.stringify(buildGeminiRequest(withToken))).not.toContain("token-for-cloudflare-only");
  });

  it("rejects a payload that does not end with the user", () => {
    expect(() =>
      parseConsultPayload({
        summary: "合計税額: 1円",
        messages: [{ role: "assistant", text: "先に答えます" }],
      }),
    ).toThrow();
  });
});

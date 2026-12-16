import { NextResponse } from "next/server";
import { CONSULT_FAILED, CONSULT_UNAVAILABLE } from "@/lib/consult-copy";
import { parseConsultPayload, requestGeminiReply } from "@/lib/consult-gemini";
import { guardConsult } from "@/lib/consult-guard";

export async function POST(request: Request) {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return NextResponse.json({ error: "JSON が読めません" }, { status: 400 });
  }

  let payload: ReturnType<typeof parseConsultPayload>;
  try {
    payload = parseConsultPayload(raw);
  } catch {
    return NextResponse.json({ error: "入力が不正です" }, { status: 400 });
  }

  const denial = await guardConsult({ turnstileToken: payload.turnstileToken, headers: request.headers });
  if (denial) {
    return NextResponse.json({ error: denial.error }, { status: denial.status });
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return NextResponse.json({ error: CONSULT_UNAVAILABLE }, { status: 503 });
  }

  try {
    const reply = await requestGeminiReply(apiKey, payload);
    return NextResponse.json({ reply });
  } catch {
    return NextResponse.json({ error: CONSULT_FAILED }, { status: 502 });
  }
}

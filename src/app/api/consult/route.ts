import { NextResponse } from "next/server";
import { CONSULT_FAILED, CONSULT_UNAVAILABLE } from "@/lib/consult-copy";
import { parseConsultPayload, readVertexConfig, requestGeminiReply } from "@/lib/consult-gemini";
import { guardConsult, type ConsultDenial } from "@/lib/consult-guard";
import { CONSULT_PASS_COOKIE, CONSULT_PASS_PATH, CONSULT_PASS_TTL_SECONDS } from "@/lib/consult-pass";

function withPass(response: NextResponse, pass: string | null): NextResponse {
  if (pass) {
    response.cookies.set(CONSULT_PASS_COOKIE, pass, {
      httpOnly: true,
      secure: true,
      sameSite: "strict",
      path: CONSULT_PASS_PATH,
      maxAge: CONSULT_PASS_TTL_SECONDS,
    });
  }
  return response;
}

function denialBody({ error, code }: ConsultDenial) {
  return code ? { error, code } : { error };
}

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

  const { denial, issuedPass } = await guardConsult({ turnstileToken: payload.turnstileToken, headers: request.headers });
  if (denial) {
    return withPass(NextResponse.json(denialBody(denial), { status: denial.status }), issuedPass);
  }

  const vertex = readVertexConfig(process.env);
  if (!vertex) {
    return withPass(NextResponse.json({ error: CONSULT_UNAVAILABLE }, { status: 503 }), issuedPass);
  }

  try {
    const reply = await requestGeminiReply(vertex, payload);
    return withPass(NextResponse.json({ reply }), issuedPass);
  } catch {
    return withPass(NextResponse.json({ error: CONSULT_FAILED }, { status: 502 }), issuedPass);
  }
}

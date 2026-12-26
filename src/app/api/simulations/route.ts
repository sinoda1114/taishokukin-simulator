import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { getCurrentUser } from "@/auth/getCurrentUser";
import { parseSimulationInput } from "@/lib/parse-input";
import { saveDenial } from "@/lib/save-guard";
import { logUsage, saveSimulation } from "@/lib/simulations";

export async function POST(request: Request) {
  await getCurrentUser();
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return NextResponse.json({ error: "JSON が読めません" }, { status: 400 });
  }
  const denial = await saveDenial(request.headers);
  if (denial) {
    return NextResponse.json({ error: denial }, { status: 429 });
  }
  try {
    const input = parseSimulationInput(raw);
    const saved = await saveSimulation(input);
    await logUsage("save", {
      benefitCount: input.benefits.length,
      kinds: input.benefits.map((b) => b.kind),
    });
    return NextResponse.json({ token: saved.token, result: saved.result });
  } catch (error) {
    if (error instanceof ZodError) {
      return NextResponse.json({ error: "入力が不正です" }, { status: 400 });
    }
    return NextResponse.json({ error: "保存に失敗しました" }, { status: 500 });
  }
}

export const CONSULT_UNAVAILABLE = "相談の準備ができていません";
export const CONSULT_FAILED = "返答を受け取れませんでした";
export const CONSULT_BUSY = "しばらくしてからもう一度送ってください";
export const CONSULT_DAILY_LIMIT = "今日の相談の上限に達しました。明日もう一度送ってください";
export const CONSULT_VERIFY_FAILED = "送信の確認が取れませんでした。もう一度送ってください";
export const CONSULT_CHECK_REQUIRED = "送る前の確認が必要です。確認のあと、もう一度送ってください";

export const CONSULT_MAX_MESSAGES = 16;
export const CONSULT_TURN_MAX_LENGTH = { user: 2000, assistant: 4000 } as const;

export function readConsultField(body: unknown, key: "error" | "reply" | "code"): string {
  if (body === null || typeof body !== "object" || !(key in body)) return "";
  const value = (body as Record<string, unknown>)[key];
  return typeof value === "string" ? value : "";
}

export type ConsultTurn = {
  id: string;
  role: "user" | "assistant";
  text: string;
};

export function createConsultTurn(
  role: ConsultTurn["role"],
  text: string,
  id: string = crypto.randomUUID(),
): ConsultTurn {
  return { id, role, text };
}

export function consultWireMessages(
  turns: readonly { role: "user" | "assistant"; text: string }[],
): { role: "user" | "assistant"; text: string }[] {
  return turns.map((turn) => ({
    role: turn.role,
    text: turn.text.trim().slice(0, CONSULT_TURN_MAX_LENGTH[turn.role]),
  }));
}

export function trimConsultMessages<T extends { role: "user" | "assistant" }>(messages: T[], max = CONSULT_MAX_MESSAGES): T[] {
  const next = messages.slice();
  while (next.length > max) {
    if (next[0]?.role === "assistant") next.shift();
    else next.splice(0, Math.min(2, next.length));
  }
  while (next[0]?.role === "assistant") next.shift();
  return next;
}

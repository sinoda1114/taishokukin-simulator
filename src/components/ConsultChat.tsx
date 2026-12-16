"use client";

import { useCallback, useEffect, useState } from "react";
import { Modal, Stack, Text, Textarea } from "@mantine/core";
import {
  CONSULT_FAILED,
  CONSULT_TURN_MAX_LENGTH,
  CONSULT_UNAVAILABLE,
  consultWireMessages,
  createConsultTurn,
  readConsultField,
  trimConsultMessages,
  type ConsultTurn,
} from "@/lib/consult-copy";
import { useTurnstile } from "./useTurnstile";

const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "";

export function ConsultChat({
  open,
  summary,
  onOpen,
  onClose,
}: {
  open: boolean;
  summary: string;
  onOpen: () => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [turns, setTurns] = useState<ConsultTurn[]>([]);
  const [needsCheck, setNeedsCheck] = useState(true);
  const [retryTurns, setRetryTurns] = useState<ConsultTurn[] | null>(null);
  const turnstile = useTurnstile(TURNSTILE_SITE_KEY);
  const { reset: resetTurnstile } = turnstile;
  const showCheck = turnstile.required && needsCheck;
  const waitingForCheck = showCheck && turnstile.token === "";

  const post = useCallback(
    async (next: ConsultTurn[], token: string, canRetry: boolean) => {
      const answer = (text: string) => setTurns((prev) => [...prev, createConsultTurn("assistant", text)]);
      setPending(true);
      try {
        const response = await fetch("/api/consult", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            summary,
            messages: consultWireMessages(next),
            ...(token ? { turnstileToken: token } : {}),
          }),
        });
        const body: unknown = await response.json().catch(() => ({}));
        if (response.status === 403) {
          setNeedsCheck(true);
          resetTurnstile();
          if (canRetry && readConsultField(body, "code") === "turnstile_required") {
            setRetryTurns(next);
            return;
          }
        } else if (response.status !== 400) {
          setNeedsCheck(false);
        }
        const error = readConsultField(body, "error");
        const reply = readConsultField(body, "reply");
        if (error === CONSULT_UNAVAILABLE) {
          answer(CONSULT_UNAVAILABLE);
          return;
        }
        const safeError = error.length > 0 && error.length <= 80 && !error.includes("\n") ? error : "";
        answer(response.ok && reply ? reply : safeError || CONSULT_FAILED);
      } catch {
        answer(CONSULT_FAILED);
        resetTurnstile();
      } finally {
        setPending(false);
      }
    },
    [summary, resetTurnstile],
  );

  useEffect(() => {
    if (!retryTurns || !turnstile.token || pending) return;
    setRetryTurns(null);
    void post(retryTurns, turnstile.token, false);
  }, [retryTurns, turnstile.token, pending, post]);

  function send() {
    const text = draft.trim();
    if (!text || pending || waitingForCheck || retryTurns) return;
    const next = trimConsultMessages([...turns, createConsultTurn("user", text)]);
    setTurns(next);
    setDraft("");
    void post(next, showCheck ? turnstile.token : "", true);
  }

  return (
    <>
      <button
        type="button"
        className="consult-fab"
        onClick={onOpen}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls="consult-dialog"
      >
        AIに相談
      </button>
      <Modal
        opened={open}
        onClose={onClose}
        title="AIに相談"
        id="consult-dialog"
        zIndex={50}
        size="md"
        classNames={{
          content: "consult-dialog",
          header: "consult-dialog-header",
          title: "consult-dialog-title",
          body: "consult-dialog-body",
        }}
        overlayProps={{ backgroundOpacity: 0.4, color: "#161c28" }}
      >
        <Stack gap="md">
          <Text size="sm" c="var(--ink-muted)" lh={1.7}>
            画面に出ている数字の説明です。税務助言ではありません。会話は保存しません。
          </Text>
          <div className="consult-log" aria-live="polite" aria-busy={pending}>
            {turns.length === 0 ? (
              <Text size="sm" c="dimmed">
                画面に出ている数字について聞けます。
              </Text>
            ) : (
              turns.map((turn) => (
                <div
                  key={turn.id}
                  className={turn.role === "user" ? "consult-turn consult-turn--user" : "consult-turn"}
                >
                  <Text size="sm" fw={600} c={turn.role === "user" ? "var(--indigo)" : "var(--ink)"}>
                    {turn.role === "user" ? "あなた" : "説明"}
                  </Text>
                  <Text size="sm" mt={4} lh={1.7} style={{ whiteSpace: "pre-wrap" }}>
                    {turn.text}
                  </Text>
                </div>
              ))
            )}
          </div>
          <Textarea
            label="相談内容"
            value={draft}
            onChange={(event) => setDraft(event.currentTarget.value)}
            minRows={3}
            maxLength={CONSULT_TURN_MAX_LENGTH.user}
            disabled={pending}
          />
          {showCheck ? <div ref={turnstile.ref} className="consult-turnstile" /> : null}
          {retryTurns ? (
            <Text size="sm" c="var(--ink-muted)">
              確認が済むと、さきほどの相談を送り直します。
            </Text>
          ) : null}
          <button
            type="button"
            className="consult-send"
            onClick={send}
            disabled={pending || waitingForCheck || retryTurns !== null || draft.trim() === ""}
          >
            {pending ? "送っています" : waitingForCheck ? "確認を待っています" : "送る"}
          </button>
        </Stack>
      </Modal>
    </>
  );
}

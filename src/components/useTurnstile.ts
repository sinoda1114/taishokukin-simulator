"use client";

import { useCallback, useEffect, useState } from "react";

type TurnstileApi = {
  render: (
    element: HTMLElement,
    options: {
      sitekey: string;
      callback: (token: string) => void;
      "expired-callback": () => void;
      "error-callback": () => void;
      language: string;
      size: "flexible";
    },
  ) => string;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

let scriptPromise: Promise<TurnstileApi> | null = null;

function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  scriptPromise ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT_URL;
    script.async = true;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("turnstile")));
    script.onerror = () => {
      scriptPromise = null;
      script.remove();
      reject(new Error("turnstile"));
    };
    document.head.appendChild(script);
  });
  return scriptPromise;
}

/**
 * Renders a Turnstile widget into the element the returned ref is attached to.
 * With no site key (local dev) nothing renders and `required` is false.
 */
export function useTurnstile(siteKey: string) {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [widgetId, setWidgetId] = useState<string | null>(null);
  const [token, setToken] = useState("");

  useEffect(() => {
    if (!siteKey || !element) return;
    let cancelled = false;
    let id: string | null = null;
    loadTurnstile()
      .then((api) => {
        if (cancelled) return;
        id = api.render(element, {
          sitekey: siteKey,
          callback: setToken,
          "expired-callback": () => setToken(""),
          "error-callback": () => setToken(""),
          language: "ja",
          size: "flexible",
        });
        setWidgetId(id);
      })
      .catch(() => setToken(""));
    return () => {
      cancelled = true;
      if (id) window.turnstile?.remove(id);
      setWidgetId(null);
      setToken("");
    };
  }, [siteKey, element]);

  const reset = useCallback(() => {
    setToken("");
    if (!widgetId) return;
    try {
      window.turnstile?.reset(widgetId);
    } catch {
      // The widget was removed (dialog closed mid-request); reopening renders a fresh one.
    }
  }, [widgetId]);

  return { ref: setElement, token, reset, required: siteKey !== "" };
}

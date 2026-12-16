import { vi } from "vitest";

export const TURNSTILE_PASS_SECRET = "1x0000000000000000000000000000000AA";
export const TURNSTILE_FAIL_SECRET = "2x0000000000000000000000000000000AA";

type FetchHandler = (url: string, init?: RequestInit) => Promise<Response>;

/** Answers siteverify the way Cloudflare's test secrets do; any other URL goes to `other`. */
export function stubSiteverify(other?: FetchHandler) {
  const calls: URLSearchParams[] = [];
  const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
    if (!String(url).startsWith("https://challenges.cloudflare.com/turnstile/v0/siteverify")) {
      if (other) return other(String(url), init);
      throw new Error(`unexpected fetch ${String(url)}`);
    }
    const form = new URLSearchParams(String(init?.body));
    calls.push(form);
    const success = form.get("secret") === TURNSTILE_PASS_SECRET;
    return new Response(JSON.stringify({ success }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, fetchMock };
}

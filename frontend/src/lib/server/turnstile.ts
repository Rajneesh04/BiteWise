/** Server-side Cloudflare Turnstile verification (server-only). */

const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export type TurnstileResult = { ok: true } | { ok: false; reason: string };

/** Verify `token` with Siteverify. Tokens are single-use and valid for 300 s. */
export async function verifyTurnstile(secret: string, token: string | null, remoteIp: string | null): Promise<TurnstileResult> {
  if (!token) return { ok: false, reason: "missing-input-response" };
  if (token.length > 2048) return { ok: false, reason: "invalid-input-response" };
  const body = new URLSearchParams({ secret, response: token });
  if (remoteIp) body.set("remoteip", remoteIp);
  try {
    const res = await fetch(SITEVERIFY, { method: "POST", body, signal: AbortSignal.timeout(10_000) });
    const data = (await res.json()) as { success?: boolean; "error-codes"?: string[] };
    return data.success ? { ok: true } : { ok: false, reason: (data["error-codes"] ?? ["unknown"]).join(",") };
  } catch {
    return { ok: false, reason: "siteverify-unreachable" };
  }
}

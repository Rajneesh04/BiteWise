/** Shared pieces of the /api/auth/* route handlers (server-only). */
import { backendBase, clientIp, errorJson } from "./proxy";
import {
  NONCE_COOKIE,
  clearCookie,
  encodeUserHeader,
  guestIdentity,
  isJson,
  originAllowed,
  sessionCookie,
  sessionsEnabled,
  signSession,
  type SessionUser,
} from "./session";

export const NO_STORE = { "cache-control": "no-store" } as const;

export function requestIp(req: Request): string | null {
  return clientIp(
    (n) => req.headers.get(n),
    process.env.BITEWISE_CLIENT_IP_HEADER || undefined,
    Number(process.env.BITEWISE_TRUSTED_PROXY_HOPS ?? "1") || 1,
  );
}

/** Checks every sign-in POST shares: origin, JSON body, sessions configured. Returns an error response or null. */
export function precheck(req: Request): Response | null {
  if (!originAllowed(req)) return errorJson(403, "bad_origin", "This request came from another site.");
  if (!isJson(req)) return errorJson(415, "unsupported_media_type", "Send JSON.");
  if (!sessionsEnabled()) return errorJson(503, "sign_in_unavailable", "Sign-in isn't available right now.");
  return null;
}

/** Parse a small JSON object body, or null. */
export async function readJsonBody(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const text = await req.text();
    if (text.length > 16 * 1024) return null;
    const v = JSON.parse(text) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Register the session with the backend (`POST /api/auth/session`: upserts the user, links the guest
 * and moves the guest's plans), then set `bw_session` and return the backend's `Me` JSON.
 */
export async function completeSignIn(req: Request, user: SessionUser, extraCookies: string[] = []): Promise<Response> {
  const guest = guestIdentity(req);
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-request-id": crypto.randomUUID(),
    "x-bitewise-user": encodeUserHeader(user),
    "x-bitewise-guest": guest.id,
  };
  const key = process.env.BITEWISE_INTERNAL_KEY;
  if (key) headers["x-bitewise-key"] = key;
  const ip = requestIp(req);
  if (ip) headers["x-bitewise-client-ip"] = ip;

  let upstream: Response;
  try {
    upstream = await fetch(`${backendBase(process.env.BITEWISE_BACKEND_URL)}/api/auth/session`, {
      method: "POST",
      headers,
      body: "{}",
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    console.error(JSON.stringify({ msg: "auth session: backend unreachable", error: String(e) }));
    return errorJson(503, "backend_unavailable", "MenuGoblin is temporarily unavailable. Please try again in a minute.", 30);
  }
  const body = await upstream.text();
  const out = new Headers({ "content-type": upstream.headers.get("content-type") ?? "application/json", ...NO_STORE });
  for (const c of extraCookies) out.append("set-cookie", c);
  if (!upstream.ok) {
    console.warn(JSON.stringify({ msg: "auth session refused", status: upstream.status }));
    return new Response(body, { status: upstream.status, headers: out });
  }
  out.append("set-cookie", sessionCookie(await signSession(user)));
  if (guest.cookie) out.append("set-cookie", guest.cookie);
  return new Response(body, { status: 200, headers: out });
}

export const clearNonceCookie = () => clearCookie(NONCE_COOKIE);

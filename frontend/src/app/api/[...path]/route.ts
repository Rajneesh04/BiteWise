import { requestIp } from "@/lib/server/auth";
import { backendBase, errorJson, forwardedSearch, matchRoute, MAX_BODY_BYTES, PASS_RESPONSE_HEADERS, TIMEOUT_MS, warnIfNoClientIp } from "@/lib/server/proxy";
import { encodeUserHeader, guestIdentity, isJson, originAllowed, readSession } from "@/lib/server/session";
import { verifyTurnstile } from "@/lib/server/turnstile";

/**
 * Same-origin proxy from the browser to the Rust backend. Static routes under /api/auth/* are
 * separate route handlers and take precedence over this catch-all.
 *
 * Reads its configuration per request (not at build time), so one image works in every environment:
 *   BITEWISE_BACKEND_URL      backend base URL or host:port (default http://127.0.0.1:8080)
 *   BITEWISE_INTERNAL_KEY     shared secret sent as x-bitewise-key
 *   BITEWISE_CLIENT_IP_HEADER header holding the visitor IP (e.g. cf-connecting-ip); default: X-Forwarded-For
 *   BITEWISE_TRUSTED_PROXY_HOPS proxies in front of this app that append to X-Forwarded-For (default 1)
 *   TURNSTILE_SECRET_KEY      when set, week generation requires a Turnstile token (x-turnstile-token)
 *   APP_ORIGIN                public origin (else BITEWISE_SITE_URL, else the request's own origin);
 *                             POSTs from any other Origin are refused (403 bad_origin)
 *   SESSION_SECRET            verifies mg_session; only a verified session becomes x-bitewise-user
 *
 * Identity headers (x-bitewise-*) are always built here; anything the browser sends is dropped.
 */
/**
 * Vercel and similar hosts stop a function at this many seconds. A week takes up to ~110 s, plus up
 * to a minute when a sleeping free backend has to wake first; TIMEOUT_MS.week (200 s) fits inside.
 */
export const maxDuration = 300;

async function proxy(req: Request, ctx: { params: Promise<{ path: string[] }> }): Promise<Response> {
  const { path } = await ctx.params;
  const cls = matchRoute(req.method, path);
  if (!cls) return errorJson(404, "not_found", "Unknown API route.");

  if (req.method === "POST") {
    if (!originAllowed(req)) return errorJson(403, "bad_origin", "This request came from another site.");
    if (!isJson(req)) return errorJson(415, "unsupported_media_type", "Send JSON.");
  }

  const ip = requestIp(req);
  warnIfNoClientIp(ip);

  let body: ArrayBuffer | undefined;
  if (req.method === "POST") {
    const declared = Number(req.headers.get("content-length") ?? "0");
    if (declared > MAX_BODY_BYTES) return errorJson(413, "payload_too_large", "The request is too large.");
    body = await req.arrayBuffer();
    if (body.byteLength > MAX_BODY_BYTES) return errorJson(413, "payload_too_large", "The request is too large.");
  }

  const turnstileSecret = process.env.TURNSTILE_SECRET_KEY;
  if (cls === "week" && turnstileSecret) {
    const check = await verifyTurnstile(turnstileSecret, req.headers.get("x-turnstile-token"), ip);
    if (!check.ok) {
      console.warn(JSON.stringify({ msg: "turnstile rejected", reason: check.reason }));
      return errorJson(403, "challenge_failed", "We couldn't confirm you're a person. Please try again.");
    }
  }

  const guest = guestIdentity(req);
  const user = await readSession(req);

  const requestId = crypto.randomUUID();
  const headers: Record<string, string> = { "x-request-id": requestId, "x-bitewise-guest": guest.id };
  if (user) headers["x-bitewise-user"] = encodeUserHeader(user);
  const contentType = req.headers.get("content-type");
  if (contentType) headers["content-type"] = contentType;
  const key = process.env.BITEWISE_INTERNAL_KEY;
  if (key) headers["x-bitewise-key"] = key;
  if (ip) headers["x-bitewise-client-ip"] = ip;

  // Abort the backend call when the visitor goes away or the route's time budget runs out.
  const signal = AbortSignal.any([req.signal, AbortSignal.timeout(TIMEOUT_MS[cls])]);
  const target = `${backendBase(process.env.BITEWISE_BACKEND_URL)}/api/${path.join("/")}${forwardedSearch(req.url)}`;

  let upstream: Response;
  try {
    upstream = await fetch(target, { method: req.method, headers, body, signal, cache: "no-store", redirect: "manual" });
  } catch (e) {
    const name = (e as Error).name;
    if (name === "TimeoutError") return withGuest(errorJson(504, "proxy_timeout", "The MenuGoblin kitchen took too long to answer. Please try again."), guest.cookie);
    if (name === "AbortError") return new Response(null, { status: 499 });
    console.error(JSON.stringify({ msg: "backend unreachable", requestId, error: String(e) }));
    return withGuest(errorJson(503, "backend_unavailable", "The MenuGoblin kitchen is temporarily unavailable. Please try again in a minute.", 30), guest.cookie);
  }

  const out = new Headers();
  for (const h of PASS_RESPONSE_HEADERS) {
    const v = upstream.headers.get(h);
    if (v) out.set(h, v);
  }
  if (!out.has("x-request-id")) out.set("x-request-id", requestId);
  if (!out.has("cache-control")) out.set("cache-control", "no-store");
  if (guest.cookie) out.append("set-cookie", guest.cookie);
  // Streams pass straight through, so week progress reaches the browser as it happens.
  return new Response(upstream.body, { status: upstream.status, headers: out });
}

function withGuest(res: Response, cookie: string | null): Response {
  if (cookie) res.headers.append("set-cookie", cookie);
  return res;
}

export const GET = proxy;
export const POST = proxy;

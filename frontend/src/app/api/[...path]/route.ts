import { backendBase, clientIp, errorJson, matchRoute, MAX_BODY_BYTES, PASS_RESPONSE_HEADERS, TIMEOUT_MS } from "@/lib/server/proxy";
import { verifyTurnstile } from "@/lib/server/turnstile";

/**
 * Same-origin proxy from the browser to the Rust backend.
 *
 * Reads its configuration per request (not at build time), so one image works in every environment:
 *   BITEWISE_BACKEND_URL      backend base URL or host:port (default http://127.0.0.1:8080)
 *   BITEWISE_INTERNAL_KEY     shared secret sent as x-bitewise-key
 *   BITEWISE_CLIENT_IP_HEADER header holding the visitor IP (e.g. cf-connecting-ip); default: X-Forwarded-For
 *   BITEWISE_TRUSTED_PROXY_HOPS proxies in front of this app that append to X-Forwarded-For (default 1)
 *   TURNSTILE_SECRET_KEY      when set, week generation requires a Turnstile token (x-turnstile-token)
 */
async function proxy(req: Request, ctx: { params: Promise<{ path: string[] }> }): Promise<Response> {
  const { path } = await ctx.params;
  const cls = matchRoute(req.method, path);
  if (!cls) return errorJson(404, "not_found", "Unknown API route.");

  const ip = clientIp(
    (n) => req.headers.get(n),
    process.env.BITEWISE_CLIENT_IP_HEADER || undefined,
    Number(process.env.BITEWISE_TRUSTED_PROXY_HOPS ?? "1") || 1,
  );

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

  const requestId = crypto.randomUUID();
  const headers: Record<string, string> = { "x-request-id": requestId };
  const contentType = req.headers.get("content-type");
  if (contentType) headers["content-type"] = contentType;
  const key = process.env.BITEWISE_INTERNAL_KEY;
  if (key) headers["x-bitewise-key"] = key;
  if (ip) headers["x-bitewise-client-ip"] = ip;

  // Abort the backend call when the visitor goes away or the route's time budget runs out.
  const signal = AbortSignal.any([req.signal, AbortSignal.timeout(TIMEOUT_MS[cls])]);
  const target = `${backendBase(process.env.BITEWISE_BACKEND_URL)}/api/${path.join("/")}`;

  let upstream: Response;
  try {
    upstream = await fetch(target, { method: req.method, headers, body, signal, cache: "no-store", redirect: "manual" });
  } catch (e) {
    const name = (e as Error).name;
    if (name === "TimeoutError") return errorJson(504, "proxy_timeout", "The BiteWise kitchen took too long to answer. Please try again.");
    if (name === "AbortError") return new Response(null, { status: 499 });
    console.error(JSON.stringify({ msg: "backend unreachable", requestId, error: String(e) }));
    return errorJson(503, "backend_unavailable", "The BiteWise kitchen is temporarily unavailable. Please try again in a minute.", 30);
  }

  const out = new Headers();
  for (const h of PASS_RESPONSE_HEADERS) {
    const v = upstream.headers.get(h);
    if (v) out.set(h, v);
  }
  if (!out.has("x-request-id")) out.set("x-request-id", requestId);
  if (!out.has("cache-control")) out.set("cache-control", "no-store");
  // Streams pass straight through, so week progress reaches the browser as it happens.
  return new Response(upstream.body, { status: upstream.status, headers: out });
}

export const GET = proxy;
export const POST = proxy;

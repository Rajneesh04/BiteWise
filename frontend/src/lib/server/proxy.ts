/**
 * Pure helpers for the /api proxy route (kept separate so they are unit-testable).
 * Server-only: never import from client components.
 */

export type RouteClass = "week" | "ai" | "cheap";

interface Allowed {
  method: "GET" | "POST";
  pattern: RegExp;
  cls: RouteClass;
}

const ID = "[A-Za-z0-9_-]{1,80}";
/** Saved-dish ids, as the backend accepts them (1–128 letters, digits, '-' or '_'). */
const RECIPE_ID = "[A-Za-z0-9_-]{1,128}";

/**
 * Every backend path the browser may reach. Anything else is a 404 without touching the backend.
 * `POST /api/auth/session` is deliberately absent: only the sign-in route handlers call it.
 */
const ALLOWED: Allowed[] = [
  { method: "GET", pattern: /^health$/, cls: "cheap" },
  { method: "GET", pattern: /^me$/, cls: "cheap" },
  { method: "GET", pattern: /^plans$/, cls: "cheap" },
  { method: "GET", pattern: /^plans\/latest$/, cls: "cheap" },
  { method: "GET", pattern: new RegExp(`^plans/${ID}$`), cls: "cheap" },
  { method: "POST", pattern: new RegExp(`^plans/${ID}/delete$`), cls: "cheap" },
  { method: "GET", pattern: /^saved$/, cls: "cheap" },
  { method: "POST", pattern: /^saved$/, cls: "cheap" },
  { method: "POST", pattern: /^saved\/import$/, cls: "cheap" },
  { method: "POST", pattern: new RegExp(`^saved/${RECIPE_ID}/delete$`), cls: "cheap" },
  { method: "POST", pattern: /^events$/, cls: "cheap" },
  { method: "POST", pattern: /^feedback$/, cls: "cheap" },
  { method: "GET", pattern: /^admin\/(summary|feedback)$/, cls: "cheap" },
  { method: "POST", pattern: /^menu$/, cls: "ai" },
  { method: "POST", pattern: /^week\/stream$/, cls: "week" },
  { method: "POST", pattern: /^week\/meals\/swap$/, cls: "ai" },
  { method: "POST", pattern: new RegExp(`^recipes/${ID}/(regenerate|substitutions)$`), cls: "ai" },
  { method: "POST", pattern: new RegExp(`^recipes/${ID}/swap$`), cls: "cheap" },
];

/** The route class for `method` + `path` (segments after /api/), or null when not allowed. */
export function matchRoute(method: string, segments: string[]): RouteClass | null {
  if (segments.some((s) => s === "" || s === "." || s === "..")) return null;
  const path = segments.join("/");
  const hit = ALLOWED.find((a) => a.method === method && a.pattern.test(path));
  return hit ? hit.cls : null;
}

/** Upper bound on how long the proxy waits for the backend, by route class. */
export const TIMEOUT_MS: Record<RouteClass, number> = {
  week: 200_000,
  ai: 100_000,
  cheap: 20_000,
};

export const MAX_BODY_BYTES = 512 * 1024;

/** `BITEWISE_BACKEND_URL` may be a full URL or a bare `host:port` (as Render's `hostport` gives). */
export function backendBase(raw: string | undefined): string {
  const value = (raw ?? "").trim() || "http://127.0.0.1:8080";
  const withScheme = /^https?:\/\//i.test(value) ? value : `http://${value}`;
  return withScheme.replace(/\/+$/, "");
}

/**
 * The visitor's IP. With `headerName` set (e.g. `cf-connecting-ip`), that header is used as is.
 * Otherwise the X-Forwarded-For entry `hops` places from the right, i.e. the address added by the
 * outermost trusted proxy; entries further left can be supplied by the client and are ignored.
 */
export function clientIp(get: (name: string) => string | null, headerName?: string, hops = 1): string | null {
  if (headerName) {
    const v = get(headerName.toLowerCase())?.trim();
    return v ? v.slice(0, 64) : null;
  }
  const xff = get("x-forwarded-for");
  if (!xff) return get("x-real-ip")?.trim().slice(0, 64) || null;
  const parts = xff
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  const idx = parts.length - Math.max(1, hops);
  const ip = parts[Math.max(0, idx)];
  return ip ? ip.slice(0, 64) : null;
}

let warnedNoClientIp = false;

/**
 * Log once per process (a JSON line) when a request arrives with no determinable client IP: the
 * backend then sees every visitor as this server and skips per-IP guest limits.
 */
export function warnIfNoClientIp(ip: string | null): void {
  if (ip || warnedNoClientIp) return;
  warnedNoClientIp = true;
  console.warn(
    JSON.stringify({
      msg: "no client IP on request; per-IP guest limits are off",
      hint: "set BITEWISE_CLIENT_IP_HEADER (e.g. cf-connecting-ip) or BITEWISE_TRUSTED_PROXY_HOPS to match the proxies in front of this app",
    }),
  );
}

/** Tests only. */
export function resetClientIpWarning(): void {
  warnedNoClientIp = false;
}

/** Response headers worth passing from the backend to the browser. */
export const PASS_RESPONSE_HEADERS = ["content-type", "cache-control", "retry-after", "x-request-id", "x-accel-buffering"];

/** Query string forwarded to the backend (plan and admin paging, ranges), capped in length. */
export function forwardedSearch(url: string): string {
  const search = new URL(url).search;
  return search.length > 1 && search.length <= 512 ? search : "";
}

export function errorJson(status: number, code: string, message: string, retryAfterSecs?: number): Response {
  const headers: Record<string, string> = { "content-type": "application/json", "cache-control": "no-store" };
  if (retryAfterSecs) headers["retry-after"] = String(retryAfterSecs);
  return new Response(
    JSON.stringify({ error: { code, message, ...(retryAfterSecs ? { retry_after_secs: retryAfterSecs } : {}) } }),
    { status, headers },
  );
}

/**
 * Identity cookies for the Next server (server-only: never import from client components).
 *
 *   bw_session  HS256 JWT signed with SESSION_SECRET: {sub, email, name, picture}, 30 days
 *   bw_guest    random UUIDv4 naming an anonymous visitor, 400 days
 *   bw_nonce    one-time nonce for the Google ID token, 30 minutes
 *
 * All are HttpOnly, SameSite=Lax, Path=/, and Secure when the public origin (APP_ORIGIN, else
 * BITEWISE_SITE_URL) is https, or in production when neither is set. See docs/freemium.md §2.
 */
import { SignJWT, jwtVerify } from "jose";

export const SESSION_COOKIE = "bw_session";
export const GUEST_COOKIE = "bw_guest";
export const NONCE_COOKIE = "bw_nonce";

export const SESSION_MAX_AGE = 30 * 24 * 60 * 60;
export const GUEST_MAX_AGE = 400 * 24 * 60 * 60;
export const NONCE_MAX_AGE = 30 * 60;

const ISSUER = "bitewise";

export interface SessionUser {
  sub: string;
  email: string;
  name: string;
  picture: string | null;
}

/** Cookies from a raw `Cookie` header. Later duplicates do not override earlier ones. */
export function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const name = part.slice(0, eq).trim();
    if (!name || name in out) continue;
    let value = part.slice(eq + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }
  return out;
}

export function readCookie(req: Request, name: string): string | null {
  return parseCookies(req.headers.get("cookie"))[name] ?? null;
}

/** The configured public origin (APP_ORIGIN, else BITEWISE_SITE_URL) without a trailing slash, or null. */
export function appOrigin(): string | null {
  for (const name of ["APP_ORIGIN", "BITEWISE_SITE_URL"]) {
    const v = (process.env[name] ?? "").trim().replace(/\/+$/, "");
    if (v) return v;
  }
  return null;
}

/** Secure cookies: the public origin is https, or (none configured) we run in production. */
export function secureCookies(): boolean {
  const origin = appOrigin();
  if (origin) return /^https:\/\//i.test(origin);
  return process.env.NODE_ENV === "production";
}

/**
 * The origin this request was addressed to: `x-forwarded-proto` (first entry) or the URL's scheme,
 * plus the `host` header or the URL's host.
 */
export function requestOrigin(req: Request): string {
  const url = new URL(req.url);
  const proto = (req.headers.get("x-forwarded-proto") ?? "").split(",")[0].trim().toLowerCase();
  const scheme = proto === "http" || proto === "https" ? proto : url.protocol.replace(/:$/, "");
  const host = (req.headers.get("host") ?? "").trim() || url.host;
  return `${scheme}://${host}`;
}

/** A `Set-Cookie` value with the MenuGoblin defaults (HttpOnly, SameSite=Lax, Path=/). */
export function serializeCookie(name: string, value: string, maxAgeSecs: number, secure = secureCookies()): string {
  const parts = [`${name}=${encodeURIComponent(value)}`, "Path=/", `Max-Age=${Math.max(0, Math.floor(maxAgeSecs))}`, "HttpOnly", "SameSite=Lax"];
  if (maxAgeSecs <= 0) parts.push("Expires=Thu, 01 Jan 1970 00:00:00 GMT");
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export const clearCookie = (name: string) => serializeCookie(name, "", 0);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const isGuestId = (v: string | null | undefined): v is string => !!v && UUID_RE.test(v);

/**
 * The visitor's guest id from `bw_guest`, or a fresh one. `cookie` is the Set-Cookie value to send
 * when the id is new (null when the browser already has a valid one).
 */
export function guestIdentity(req: Request): { id: string; cookie: string | null } {
  const existing = readCookie(req, GUEST_COOKIE);
  if (isGuestId(existing)) return { id: existing.toLowerCase(), cookie: null };
  const id = crypto.randomUUID();
  return { id, cookie: serializeCookie(GUEST_COOKIE, id, GUEST_MAX_AGE) };
}

function secretKey(): Uint8Array | null {
  const s = process.env.SESSION_SECRET ?? "";
  // Short secrets are refused so a placeholder can't silently sign real sessions.
  return s.length >= 32 ? new TextEncoder().encode(s) : null;
}

/** True when SESSION_SECRET is set (at least 32 characters), i.e. sessions can be issued. */
export const sessionsEnabled = () => secretKey() !== null;

export async function signSession(user: SessionUser, now = Date.now()): Promise<string> {
  const key = secretKey();
  if (!key) throw new Error("SESSION_SECRET is not set (min 32 characters)");
  const iat = Math.floor(now / 1000);
  return new SignJWT({ email: user.email, name: user.name, picture: user.picture })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(user.sub)
    .setIssuer(ISSUER)
    .setIssuedAt(iat)
    .setExpirationTime(iat + SESSION_MAX_AGE)
    .sign(key);
}

/** The user in a session token, or null when it is missing, expired, tampered with or sessions are off. */
export async function verifySession(token: string | null | undefined): Promise<SessionUser | null> {
  const key = secretKey();
  if (!key || !token || token.length > 4096) return null;
  try {
    const { payload } = await jwtVerify(token, key, { algorithms: ["HS256"], issuer: ISSUER });
    if (typeof payload.sub !== "string" || !payload.sub || typeof payload.email !== "string") return null;
    return {
      sub: payload.sub,
      email: payload.email,
      name: typeof payload.name === "string" ? payload.name : "",
      picture: typeof payload.picture === "string" ? payload.picture : null,
    };
  } catch {
    return null;
  }
}

export const readSession = (req: Request) => verifySession(readCookie(req, SESSION_COOKIE));

export const sessionCookie = (token: string) => serializeCookie(SESSION_COOKIE, token, SESSION_MAX_AGE);

/** `x-bitewise-user` value: base64url(JSON {sub, email, name, picture}). */
export function encodeUserHeader(u: SessionUser): string {
  const json = JSON.stringify({ sub: u.sub, email: u.email, name: u.name, picture: u.picture });
  return Buffer.from(json, "utf8").toString("base64url");
}

/**
 * CSRF guard for state-changing requests: a present Origin header must match the public origin
 * (APP_ORIGIN, else BITEWISE_SITE_URL), or, with neither set, the origin the request was sent to.
 * Requests without Origin (same-origin GETs, server-to-server) are allowed.
 */
export function originAllowed(req: Request, expected = appOrigin()): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  const want = expected ?? requestOrigin(req);
  return origin.replace(/\/+$/, "").toLowerCase() === want.replace(/\/+$/, "").toLowerCase();
}

export function isJson(req: Request): boolean {
  const ct = (req.headers.get("content-type") ?? "").toLowerCase();
  return ct.split(";")[0].trim() === "application/json";
}

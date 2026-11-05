// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  NONCE_MAX_AGE,
  appOrigin,
  encodeUserHeader,
  guestIdentity,
  isGuestId,
  isJson,
  originAllowed,
  parseCookies,
  requestOrigin,
  secureCookies,
  serializeCookie,
  signSession,
  verifySession,
} from "../server/session";
import { verifyGoogleIdToken } from "../server/google";
import { requestIp } from "../server/auth";
import { resetClientIpWarning, warnIfNoClientIp } from "../server/proxy";

const env = { ...process.env };
afterEach(() => {
  process.env = { ...env };
  vi.restoreAllMocks();
});
const setEnv = (vars: Record<string, string | undefined>) => {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
};

const user = { sub: "dev:a@b.c", email: "a@b.c", name: "A", picture: null };
const req = (headers: Record<string, string> = {}, method = "POST") => new Request("http://localhost/api/x", { method, headers });

describe("session tokens", () => {
  it("round-trip and reject tampering, expiry and a missing secret", async () => {
    process.env.SESSION_SECRET = "s".repeat(40);
    const token = await signSession(user);
    expect(await verifySession(token)).toEqual(user);
    const [h, p, sig] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, "base64url").toString()), sub: "evil" })).toString("base64url");
    expect(await verifySession(`${h}.${forged}.${sig}`)).toBeNull();
    expect(await verifySession(await signSession(user, Date.now() - 31 * 24 * 3600 * 1000))).toBeNull();
    process.env.SESSION_SECRET = "t".repeat(40);
    expect(await verifySession(token)).toBeNull();
    process.env.SESSION_SECRET = "short";
    expect(await verifySession(token)).toBeNull();
    await expect(signSession(user)).rejects.toThrow();
  });

  it("encodes the user header as base64url JSON", () => {
    expect(JSON.parse(Buffer.from(encodeUserHeader(user), "base64url").toString())).toEqual(user);
  });
});

describe("cookies", () => {
  it("parses and serializes", () => {
    expect(parseCookies("a=1; mg_guest=x%20y; a=2")).toEqual({ a: "1", mg_guest: "x y" });
    expect(parseCookies(null)).toEqual({});
    const c = serializeCookie("mg_session", "v", 60, false);
    expect(c).toBe("mg_session=v; Path=/; Max-Age=60; HttpOnly; SameSite=Lax");
    process.env.APP_ORIGIN = "https://bitewise.example";
    expect(serializeCookie("mg_session", "v", 60)).toContain("; Secure");
    expect(serializeCookie("mg_session", "", 0)).toContain("Max-Age=0");
  });

  it("keeps a valid guest id and replaces anything else", () => {
    const id = "6f1c2b9e-1d2a-4c3b-8a7f-0e1d2c3b4a59";
    expect(guestIdentity(req({ cookie: `mg_guest=${id}` }))).toEqual({ id, cookie: null });
    const fresh = guestIdentity(req({ cookie: "mg_guest=not-a-uuid" }));
    expect(isGuestId(fresh.id)).toBe(true);
    expect(fresh.cookie).toMatch(/^mg_guest=[0-9a-f-]{36}; Path=\/; Max-Age=34560000; HttpOnly; SameSite=Lax$/);
  });
});

describe("public origin and Secure cookies", () => {
  it("uses APP_ORIGIN, else BITEWISE_SITE_URL", () => {
    setEnv({ APP_ORIGIN: undefined, BITEWISE_SITE_URL: undefined });
    expect(appOrigin()).toBeNull();
    setEnv({ BITEWISE_SITE_URL: "https://site.example/" });
    expect(appOrigin()).toBe("https://site.example");
    setEnv({ APP_ORIGIN: "https://app.example" });
    expect(appOrigin()).toBe("https://app.example");
  });

  it("marks cookies Secure for an https origin, or in production when no origin is configured", () => {
    setEnv({ APP_ORIGIN: undefined, BITEWISE_SITE_URL: undefined, NODE_ENV: "development" });
    expect(secureCookies()).toBe(false);
    setEnv({ NODE_ENV: "production" });
    expect(secureCookies()).toBe(true);
    expect(serializeCookie("mg_guest", "v", 60)).toContain("; Secure");
    setEnv({ BITEWISE_SITE_URL: "http://localhost:3000" });
    expect(secureCookies()).toBe(false);
    setEnv({ BITEWISE_SITE_URL: "https://bitewise.example", NODE_ENV: "development" });
    expect(secureCookies()).toBe(true);
  });

  it("keeps the nonce for 30 minutes", () => {
    expect(NONCE_MAX_AGE).toBe(30 * 60);
  });
});

describe("request guards", () => {
  it("without a configured origin, compares Origin to the request's own origin", () => {
    setEnv({ APP_ORIGIN: undefined, BITEWISE_SITE_URL: undefined });
    expect(originAllowed(req({ origin: "https://evil.example" }))).toBe(false);
    expect(originAllowed(req({ origin: "http://localhost" }))).toBe(true);
    const proxied = (origin: string) =>
      new Request("http://10.0.0.5:3000/api/x", { method: "POST", headers: { origin, host: "bitewise.example", "x-forwarded-proto": "https" } });
    expect(requestOrigin(proxied("x"))).toBe("https://bitewise.example");
    expect(originAllowed(proxied("https://bitewise.example"))).toBe(true);
    expect(originAllowed(proxied("http://bitewise.example"))).toBe(false);
    expect(originAllowed(proxied("https://evil.example"))).toBe(false);
    expect(requestOrigin(new Request("http://localhost:3101/a", { headers: { host: "localhost:3101" } }))).toBe("http://localhost:3101");
  });

  it("checks Origin against BITEWISE_SITE_URL when APP_ORIGIN is unset", () => {
    setEnv({ APP_ORIGIN: undefined, BITEWISE_SITE_URL: "https://site.example" });
    expect(originAllowed(req({ origin: "https://site.example" }))).toBe(true);
    expect(originAllowed(req({ origin: "http://localhost" }))).toBe(false);
  });

  it("checks Origin against APP_ORIGIN when set", () => {
    process.env.APP_ORIGIN = "https://bitewise.example/";
    expect(originAllowed(req({ origin: "https://evil.example" }))).toBe(false);
    expect(originAllowed(req({ origin: "https://bitewise.example" }))).toBe(true);
    expect(originAllowed(req({}))).toBe(true);
  });

  it("requires a JSON content type", () => {
    expect(isJson(req({ "content-type": "application/json; charset=utf-8" }))).toBe(true);
    expect(isJson(req({ "content-type": "text/plain" }))).toBe(false);
    expect(isJson(req({}))).toBe(false);
  });
});

describe("google id tokens", () => {
  it("rejects garbage before any network call", async () => {
    await expect(verifyGoogleIdToken("not-a-jwt", "client", "n")).rejects.toMatchObject({ name: "GoogleTokenError" });
    await expect(verifyGoogleIdToken("", "client", "n")).rejects.toMatchObject({ reason: "malformed" });
  });
});

describe("client IP warning", () => {
  it("warns once, as a JSON line naming the settings, when no client IP is known", () => {
    resetClientIpWarning();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    setEnv({ BITEWISE_CLIENT_IP_HEADER: undefined, BITEWISE_TRUSTED_PROXY_HOPS: undefined });
    warnIfNoClientIp(requestIp(req({ "x-forwarded-for": "203.0.113.9" })));
    expect(warn).not.toHaveBeenCalled();
    warnIfNoClientIp(requestIp(req({})));
    warnIfNoClientIp(requestIp(req({})));
    expect(warn).toHaveBeenCalledTimes(1);
    const line = JSON.parse(String(warn.mock.calls[0][0]));
    expect(line.msg).toMatch(/no client IP/);
    expect(line.hint).toContain("BITEWISE_CLIENT_IP_HEADER");
    expect(line.hint).toContain("BITEWISE_TRUSTED_PROXY_HOPS");
  });
});

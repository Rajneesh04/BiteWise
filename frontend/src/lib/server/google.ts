/** Google ID-token verification for Sign in with Google (server-only). */
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import type { SessionUser } from "./session";

const JWKS_URL = new URL("https://www.googleapis.com/oauth2/v3/certs");
const ISSUERS = ["accounts.google.com", "https://accounts.google.com"];

// One key set per process: jose caches the keys and refetches when Google rotates them.
let jwks: ReturnType<typeof createRemoteJWKSet> | null = null;
const keys = () => (jwks ??= createRemoteJWKSet(JWKS_URL, { timeoutDuration: 5_000, cooldownDuration: 30_000 }));

export class GoogleTokenError extends Error {
  constructor(public readonly reason: string) {
    super(reason);
    this.name = "GoogleTokenError";
  }
}

interface GoogleClaims extends JWTPayload {
  email?: string;
  email_verified?: boolean | string;
  name?: string;
  picture?: string;
  nonce?: string;
}

/**
 * Verify a GIS credential: RS256 against Google's JWKS, `aud` = our client id, Google issuer,
 * not expired (5 s leeway), `nonce` = the one we issued, and a verified email. Users are keyed by `sub`.
 */
export async function verifyGoogleIdToken(credential: string, clientId: string, expectedNonce: string): Promise<SessionUser> {
  if (!credential || credential.length > 8192) throw new GoogleTokenError("malformed");
  let payload: GoogleClaims;
  try {
    ({ payload } = await jwtVerify<GoogleClaims>(credential, keys(), {
      algorithms: ["RS256"],
      audience: clientId,
      issuer: ISSUERS,
      clockTolerance: 5,
    }));
  } catch (e) {
    throw new GoogleTokenError((e as { code?: string }).code ?? "invalid");
  }
  if (!expectedNonce || payload.nonce !== expectedNonce) throw new GoogleTokenError("nonce_mismatch");
  if (payload.email_verified !== true && payload.email_verified !== "true") throw new GoogleTokenError("email_unverified");
  if (typeof payload.sub !== "string" || !payload.sub || typeof payload.email !== "string") throw new GoogleTokenError("missing_claims");
  return {
    sub: payload.sub,
    email: payload.email,
    name: typeof payload.name === "string" ? payload.name.slice(0, 200) : "",
    picture: typeof payload.picture === "string" && /^https:\/\//.test(payload.picture) ? payload.picture : null,
  };
}

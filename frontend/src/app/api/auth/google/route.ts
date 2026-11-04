import { clearNonceCookie, completeSignIn, precheck, readJsonBody } from "@/lib/server/auth";
import { GoogleTokenError, verifyGoogleIdToken } from "@/lib/server/google";
import { errorJson } from "@/lib/server/proxy";
import { NONCE_COOKIE, readCookie } from "@/lib/server/session";

/** Sign in with a Google Identity Services credential (ID token). Body: {credential}. */
export async function POST(req: Request) {
  const bad = precheck(req);
  if (bad) return bad;
  const clientId = (process.env.GOOGLE_CLIENT_ID ?? "").trim();
  if (!clientId) return errorJson(503, "sign_in_unavailable", "Sign-in isn't available right now.");

  const body = await readJsonBody(req);
  const credential = typeof body?.credential === "string" ? body.credential : "";
  const nonce = readCookie(req, NONCE_COOKIE) ?? "";

  let user;
  try {
    user = await verifyGoogleIdToken(credential, clientId, nonce);
  } catch (e) {
    const reason = e instanceof GoogleTokenError ? e.reason : "invalid";
    console.warn(JSON.stringify({ msg: "google sign-in rejected", reason }));
    const res = errorJson(401, "invalid_credential", "We couldn't sign you in with Google. Please try again.");
    // The nonce is single-use either way.
    res.headers.append("set-cookie", clearNonceCookie());
    return res;
  }
  return completeSignIn(req, user, [clearNonceCookie()]);
}

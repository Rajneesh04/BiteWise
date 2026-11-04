import { connection } from "next/server";
import { NONCE_COOKIE, NONCE_MAX_AGE, serializeCookie, sessionsEnabled } from "@/lib/server/session";

/**
 * A fresh one-time nonce for Google Identity Services, remembered in the `bw_nonce` cookie, plus the
 * public client id. `clientId` is null when Google sign-in isn't configured (the UI then hides it).
 */
export async function GET() {
  await connection();
  const clientId = (process.env.GOOGLE_CLIENT_ID ?? "").trim();
  if (!clientId || !sessionsEnabled()) {
    return Response.json({ nonce: null, clientId: null }, { headers: { "cache-control": "no-store" } });
  }
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url");
  const headers = new Headers({ "cache-control": "no-store" });
  headers.append("set-cookie", serializeCookie(NONCE_COOKIE, nonce, NONCE_MAX_AGE));
  return Response.json({ nonce, clientId }, { headers });
}

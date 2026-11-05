import { errorJson } from "@/lib/server/proxy";
import { SESSION_COOKIE, clearCookie, originAllowed } from "@/lib/server/session";

/** Sign out: clears `mg_session`. The guest cookie stays, so the visitor is a guest again. */
export async function POST(req: Request) {
  if (!originAllowed(req)) return errorJson(403, "bad_origin", "This request came from another site.");
  const headers = new Headers({ "cache-control": "no-store" });
  headers.append("set-cookie", clearCookie(SESSION_COOKIE));
  return new Response(null, { status: 204, headers });
}

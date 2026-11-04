import { completeSignIn, precheck, readJsonBody } from "@/lib/server/auth";
import { errorJson } from "@/lib/server/proxy";

/**
 * Development / e2e sign-in without Google: {email, name}. Exists only when BITEWISE_DEV_LOGIN=1;
 * otherwise it is indistinguishable from an unknown route. Never enable in production.
 */
export async function POST(req: Request) {
  if (process.env.BITEWISE_DEV_LOGIN !== "1") return errorJson(404, "not_found", "Unknown API route.");
  const bad = precheck(req);
  if (bad) return bad;
  const body = await readJsonBody(req);
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!/^[^\s@]{1,64}@[^\s@]{1,190}$/.test(email)) return errorJson(422, "invalid_input", "Give a valid email.");
  const name = typeof body?.name === "string" && body.name.trim() ? body.name.trim().slice(0, 200) : email.split("@")[0];
  console.warn(JSON.stringify({ msg: "dev sign-in (BITEWISE_DEV_LOGIN=1); never enable in production", email }));
  return completeSignIn(req, { sub: `dev:${email}`, email, name, picture: null });
}

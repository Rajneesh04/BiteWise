import { connection } from "next/server";

/** Public runtime configuration for the browser (read per request, never baked into the build). */
export async function GET() {
  await connection();
  return Response.json(
    { turnstileSiteKey: process.env.TURNSTILE_SITE_KEY || null },
    { headers: { "cache-control": "no-store" } },
  );
}

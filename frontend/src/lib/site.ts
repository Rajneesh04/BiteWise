/**
 * Public site URL for canonical links, the sitemap and social cards (e.g. https://bitewise.example).
 * Read at build time: pass BITEWISE_SITE_URL as a Docker build argument.
 */
export const SITE_URL: string | null = process.env.BITEWISE_SITE_URL?.trim().replace(/\/+$/, "") || null;

export const SITE_NAME = "MenuGoblin";
export const SITE_DESCRIPTION =
  "Plan seven days of meals from the ingredients you have, sized to your daily calories, protein, carbs and fat, with a grocery checklist and printable A4 plan.";

/** Public pages, for the sitemap. */
export const PUBLIC_PATHS = ["/", "/pricing", "/contact", "/terms", "/privacy", "/disclaimer"] as const;

import type { MetadataRoute } from "next";
import { PUBLIC_PATHS, SITE_URL } from "@/lib/site";

/** Indexable pages. /admin is deliberately left out (it is also noindex and disallowed in robots). */
const SITEMAP_PATHS: readonly string[] = Array.from(new Set<string>([...PUBLIC_PATHS, "/pricing", "/contact"])).filter((p) => !p.startsWith("/admin"));

export default function sitemap(): MetadataRoute.Sitemap {
  if (!SITE_URL) return [];
  return SITEMAP_PATHS.map((p) => ({ url: `${SITE_URL}${p === "/" ? "" : p}`, changeFrequency: p === "/" ? "weekly" : "yearly", priority: p === "/" ? 1 : p === "/pricing" ? 0.6 : 0.3 }));
}

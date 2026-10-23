import type { NextConfig } from "next";

// The browser only ever talks to this Next.js origin; /api/* is proxied to the
// Rust backend so API credentials and the backend address stay server-side.
const backendUrl = process.env.BITEWISE_BACKEND_URL ?? process.env.MENUGOBLIN_BACKEND_URL ?? "http://127.0.0.1:8080";

const nextConfig: NextConfig = {
  output: "standalone",
  experimental: {
    // Rewrites are proxied with a 30 s default timeout. A live 7-day plan is
    // several model calls (one per meal slot, run in parallel, plus retries),
    // so allow up to 5 minutes before the proxy gives up.
    proxyTimeout: 300_000,
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  images: {
    // Unsplash photo URLs carry sizing query params, so `search` is left open.
    remotePatterns: [{ protocol: "https", hostname: "images.unsplash.com", pathname: "/photo-*" }],
  },
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${backendUrl}/api/:path*` }];
  },
};

export default nextConfig;

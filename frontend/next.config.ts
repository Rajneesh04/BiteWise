import type { NextConfig } from "next";

// The browser only ever talks to this Next.js origin; /api/* is proxied to the
// Rust backend so API credentials and the backend address stay server-side.
const backendUrl = process.env.BITEWISE_BACKEND_URL ?? process.env.MENUGOBLIN_BACKEND_URL ?? "http://127.0.0.1:8080";

const nextConfig: NextConfig = {
  output: "standalone",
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

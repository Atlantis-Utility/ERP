import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Next 16 blocks dev-only resources (/_next/webpack-hmr and the rest) for
  // any host it wasn't started on, so opening the dev server at 127.0.0.1
  // instead of localhost serves the HTML and then nothing: a blank page with
  // only a WebSocket handshake error in the console. 127.0.0.1 is worth
  // keeping usable - it has its own cookie jar, which is how you run this
  // and the portal side by side without their sessions piling up on one
  // host and overflowing the request header limit. Development only.
  allowedDevOrigins: ["127.0.0.1"],
  experimental: {
    optimizePackageImports: ["recharts"],
  },
};

export default nextConfig;

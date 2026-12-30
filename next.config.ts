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
  // Marketing videos run a real ffmpeg binary, which has to stay a file on
  // disk and has to be copied into the functions that use it. Same for the
  // fonts and logo its graphics are drawn with.
  serverExternalPackages: ["ffmpeg-static"],
  outputFileTracingIncludes: {
    "/api/marketing/posts/\\[id\\]/**": ["./node_modules/ffmpeg-static/ffmpeg*", "./lib/marketing/fonts/*", "./lib/marketing/brand/*"],
    "/api/cron/marketing": ["./node_modules/ffmpeg-static/ffmpeg*", "./lib/marketing/fonts/*", "./lib/marketing/brand/*"],
  },
  experimental: {
    optimizePackageImports: ["recharts"],
  },
};

export default nextConfig;

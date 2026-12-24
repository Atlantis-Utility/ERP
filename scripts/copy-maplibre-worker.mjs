/**
 * Put MapLibre's worker somewhere the browser can actually fetch it.
 *
 * MapLibre starts a web worker to parse vector tiles, and it works out where
 * that worker lives with `new URL("./maplibre-gl-worker.mjs", import.meta.url)`.
 * That is correct in a plain ES module and wrong the moment a bundler is
 * involved: Turbopack rewrites the library into /_next/static/chunks/<hash>.js,
 * so the URL resolves next to the chunk, where no such file exists. The map
 * then renders a blank canvas and logs "Worker failed to load" -- the pins are
 * drawn, the basemap never arrives.
 *
 * The fix MapLibre offers is setWorkerUrl(), which needs the worker served at
 * a stable path. So this copies it into public/ before a build or a dev
 * server starts. It is a copy of a dependency, which is why it is generated
 * on every run and gitignored rather than committed: a stale copy of half a
 * megabyte of somebody else's parser is a bug nobody would think to look for.
 */
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const pkgPath = require.resolve("maplibre-gl/package.json");
const dist = join(dirname(pkgPath), "dist");
const outDir = join(process.cwd(), "public", "maplibre");

mkdirSync(outDir, { recursive: true });
copyFileSync(join(dist, "maplibre-gl-worker.mjs"), join(outDir, "maplibre-gl-worker.mjs"));

const { version } = JSON.parse(readFileSync(pkgPath, "utf8"));
console.log(`maplibre worker ${version} -> public/maplibre/maplibre-gl-worker.mjs`);

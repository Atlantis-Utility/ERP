"use client";

import { useEffect, useRef } from "react";
import "maplibre-gl/dist/maplibre-gl.css";
import type { Map as MapLibreMap, Marker, Popup } from "maplibre-gl";
import { useTheme } from "@/lib/theme-context";

/**
 * The map itself, kept apart from the page so the page stays about customers.
 *
 * MapLibre GL is loaded on demand inside the effect rather than imported at
 * the top of the file. It is around 800KB and reaches for `window` as it
 * initialises, so a static import would both break the server render and make
 * every other page in the app pay for a library only this one uses.
 */

export interface MapPoint {
  id: string;
  label: string;
  sublabel: string;
  lat: number;
  lon: number;
  /** Drives the pin colour. "hq" is us; the rest are account states. */
  kind: "hq" | "open" | "suspended" | "terminated" | "other";
  /** Miles from the office, already worked out. */
  miles?: number;
  href?: string;
}

interface Props {
  points: MapPoint[];
  /** The office, so the rings have a centre. Null until it has been placed. */
  origin: { lat: number; lon: number } | null;
  /** Which point the page wants looked at, if any. */
  focusId?: string | null;
  /**
   * Bumped every time the page asks again, even for the same point. Without
   * it, clicking the same row twice is a no-op: the effect below is keyed on
   * what changed, and the id has not.
   */
  focusNonce?: number;
  showRings: boolean;
  onSelect?: (id: string) => void;
}

/**
 * OpenFreeMap serves OpenStreetMap vector tiles with no key, no account and
 * no request limit, which is the whole reason it is here: every alternative
 * either wants a credit card or a key that expires.
 *
 * It is one person's free service, offered as-is, so `fallbackStyle` below
 * assumes it can disappear. Swapping to a paid provider is a change to these
 * two URLs and nothing else.
 */
const STYLE = {
  light: "https://tiles.openfreemap.org/styles/positron",
  dark: "https://tiles.openfreemap.org/styles/dark",
};

/**
 * What to draw when the tile server cannot be reached.
 *
 * A blank page would be the obvious outcome, and the wrong one: the pins are
 * ours and their positions are in our database, so they can still be shown
 * against an empty background. The customer who is 40 miles out is still 40
 * miles out without a coastline drawn behind them.
 */
function fallbackStyle(dark: boolean) {
  return {
    version: 8 as const,
    sources: {},
    layers: [
      {
        id: "background",
        type: "background" as const,
        paint: { "background-color": dark ? "#1c1917" : "#f1ece9" },
      },
    ],
  };
}

const PIN_COLOR: Record<MapPoint["kind"], string> = {
  hq: "var(--brand)",
  open: "var(--ink-green)",
  suspended: "var(--ink-amber)",
  terminated: "var(--ink-slate)",
  other: "var(--ink-slate)",
};

/** A circle of `miles` radius around a point, as a GeoJSON ring. */
function ringPolygon(center: { lat: number; lon: number }, miles: number) {
  const steps = 128;
  const latRadius = miles / 69.0; // a degree of latitude is ~69 miles anywhere
  const lonRadius = miles / (69.0 * Math.cos((center.lat * Math.PI) / 180));
  const coords: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * 2 * Math.PI;
    coords.push([center.lon + lonRadius * Math.cos(t), center.lat + latRadius * Math.sin(t)]);
  }
  return {
    type: "Feature" as const,
    properties: { miles },
    geometry: { type: "Polygon" as const, coordinates: [coords] },
  };
}

const RING_MILES = [10, 25, 50];

export default function CustomerMap({
  points,
  origin,
  focusId,
  focusNonce,
  showRings,
  onSelect,
}: Props) {
  const holder = useRef<HTMLDivElement | null>(null);
  const map = useRef<MapLibreMap | null>(null);
  const markers = useRef(new Map<string, Marker>());
  const openPopup = useRef<Popup | null>(null);
  const fitted = useRef(false);
  const { theme } = useTheme();
  const appliedTheme = useRef<string | null>(null);

  // Latest props, read from inside listeners that are registered once.
  const latest = useRef({ points, origin, showRings, onSelect });
  latest.current = { points, origin, showRings, onSelect };

  // ---- create the map once -------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    let created: MapLibreMap | null = null;
    let resize: ResizeObserver | null = null;
    const pins = markers.current;

    (async () => {
      // MapLibre 6 is pure ESM with named exports and no default export, so
      // this is `{ Map }` rather than the `maplibregl.Map` of the old UMD
      // bundle most examples still show.
      const { Map, NavigationControl, ScaleControl, setWorkerUrl } = await import("maplibre-gl");
      if (cancelled || !holder.current) return;

      // MapLibre finds its tile-parsing worker with
      // `new URL("./maplibre-gl-worker.mjs", import.meta.url)`, which is
      // right in a plain module and wrong behind a bundler: Turbopack has
      // rewritten this file into /_next/static/chunks/<hash>.js, so that
      // resolves to a path with no worker at it. The symptom is a blank
      // canvas with the pins drawn on it and one console line about the
      // worker. scripts/copy-maplibre-worker.mjs puts the real file at a
      // fixed path before every build; this points the library at it.
      setWorkerUrl("/maplibre/maplibre-gl-worker.mjs");

      const dark = document.documentElement.classList.contains("dark");
      const m = new Map({
        container: holder.current,
        style: dark ? STYLE.dark : STYLE.light,
        center: [-119.2376, 34.257], // Ventura, until the pins say otherwise
        zoom: 9,
        attributionControl: { compact: true },
      });
      created = m;
      m.addControl(new NavigationControl({ showCompass: false }), "top-right");
      m.addControl(new ScaleControl({ unit: "imperial" }), "bottom-left");

      // If the basemap cannot be reached, drop it and keep the pins. A blank
      // page would be the obvious outcome and the wrong one: the positions
      // are ours, and a customer 40 miles out is still 40 miles out with no
      // coastline drawn behind them. Once only, or a failing tile server
      // would have us swapping styles on every tile it refuses.
      let fellBack = false;
      m.on("error", (e) => {
        const message = String(e?.error?.message ?? "");
        if (fellBack || !/style|tile|source|sprite|glyph/i.test(message)) return;
        fellBack = true;
        try {
          m.setStyle(fallbackStyle(document.documentElement.classList.contains("dark")));
        } catch {
          /* nothing further to try; the pins stay on a blank canvas */
        }
      });

      // The rings live in the style, so they have to be put back every time
      // the style changes - which is what switching to dark mode does.
      m.on("style.load", () => drawRings(m));

      map.current = m;

      // The card this sits in is sized by a flex/grid parent, so its height
      // is not final when the map is constructed: MapLibre measures once and
      // keeps a canvas that is too short, with the pins placed against it.
      // Watching the box is also what keeps the map right when the sidebar
      // collapses or the window changes.
      if (holder.current) {
        resize = new ResizeObserver(() => m.resize());
        resize.observe(holder.current);
      }
    })();

    return () => {
      cancelled = true;
      resize?.disconnect();
      created?.remove();
      map.current = null;
      pins.clear();
    };
  }, []);

  // ---- theme ---------------------------------------------------------------
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    if (appliedTheme.current === null) {
      // First run: the map was built with this theme's style a moment ago.
      appliedTheme.current = theme;
      return;
    }
    if (appliedTheme.current === theme) return;
    appliedTheme.current = theme;
    // Markers are DOM nodes on top of the canvas, not part of the style, so
    // they survive this; the rings do not, and style.load puts them back.
    m.setStyle(theme === "dark" ? STYLE.dark : STYLE.light);
  }, [theme]);

  // ---- rings ---------------------------------------------------------------
  function drawRings(m: MapLibreMap) {
    const { origin: o, showRings: on } = latest.current;
    const data = {
      type: "FeatureCollection" as const,
      features: o && on ? RING_MILES.map((mi) => ringPolygon(o, mi)) : [],
    };
    const existing = m.getSource("distance-rings") as { setData?: (d: unknown) => void } | undefined;
    if (existing?.setData) {
      existing.setData(data);
      return;
    }
    if (!m.isStyleLoaded()) return;
    m.addSource("distance-rings", { type: "geojson", data });
    m.addLayer({
      id: "distance-rings-line",
      type: "line",
      source: "distance-rings",
      paint: {
        "line-color": "#df3700",
        "line-width": 1,
        "line-opacity": 0.35,
        "line-dasharray": [2, 3],
      },
    });
    m.addLayer({
      id: "distance-rings-label",
      type: "symbol",
      source: "distance-rings",
      layout: {
        "symbol-placement": "line",
        "text-field": ["concat", ["get", "miles"], " mi"],
        // Named explicitly because MapLibre's default font stack is Open
        // Sans, which OpenFreeMap does not host: left to itself this layer
        // asks for a glyph range that 404s and the labels never appear. The
        // basemap's own labels use Noto, so this matches them.
        "text-font": ["Noto Sans Regular"],
        "text-size": 10,
        "text-offset": [0, -0.6],
      },
      paint: {
        "text-color": "#df3700",
        "text-halo-color": "rgba(255,255,255,0.85)",
        "text-halo-width": 1.5,
        "text-opacity": 0.8,
      },
    });
  }

  useEffect(() => {
    const m = map.current;
    if (m) drawRings(m);
  }, [showRings, origin?.lat, origin?.lon]);

  // ---- markers -------------------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const m = map.current;
      if (!m) return;
      const { Marker, Popup, LngLatBounds } = await import("maplibre-gl");
      if (cancelled) return;

      const wanted = new Set(points.map((p) => p.id));
      for (const [id, marker] of markers.current) {
        if (!wanted.has(id)) {
          marker.remove();
          markers.current.delete(id);
        }
      }

      for (const p of points) {
        const existing = markers.current.get(p.id);
        if (existing) {
          existing.setLngLat([p.lon, p.lat]);
          continue;
        }
        const el = document.createElement("button");
        el.type = "button";
        el.setAttribute("aria-label", p.label);
        el.className = p.kind === "hq" ? "map-pin map-pin-hq" : "map-pin";
        el.style.setProperty("--pin", PIN_COLOR[p.kind]);

        const popup = new Popup({
          offset: 14,
          closeButton: false,
          maxWidth: "280px",
          className: "map-popup",
        }).setHTML(popupHtml(p));

        const marker = new Marker({ element: el })
          .setLngLat([p.lon, p.lat])
          .setPopup(popup)
          .addTo(m);

        el.addEventListener("click", () => {
          openPopup.current = popup;
          latest.current.onSelect?.(p.id);
        });
        markers.current.set(p.id, marker);
      }

      // Frame everything, but only the first time pins arrive: refitting on
      // every filter change would yank the view out from under somebody who
      // had just zoomed in on a town.
      if (!fitted.current && points.length > 0) {
        // Framed on where the business is, not on its furthest edge.
        //
        // Four customers are 100 to 300 miles out, and fitting all 146
        // opens the map on the whole of California with every other pin in
        // one unreadable clot over Ventura. So the outermost 5% sit outside
        // the opening frame -- they are still drawn, still in the list, and
        // one zoom out brings them in. Only a measured distance can be
        // ranked, so with no office placed this falls back to everything.
        const ranked = points
          .filter((p) => p.miles !== undefined)
          .sort((a, b) => a.miles! - b.miles!);
        const keep =
          ranked.length >= 12
            ? ranked.slice(0, Math.ceil(ranked.length * 0.95))
            : points;
        const b = new LngLatBounds();
        for (const p of keep) b.extend([p.lon, p.lat]);
        if (origin) b.extend([origin.lon, origin.lat]);
        m.fitBounds(b, { padding: 56, maxZoom: 12, duration: 0 });
        fitted.current = true;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [points, origin]);

  // ---- the page asked us to look at someone --------------------------------
  useEffect(() => {
    if (!focusId) return;
    const m = map.current;
    const marker = markers.current.get(focusId);
    if (!m || !marker) return;
    m.flyTo({ center: marker.getLngLat(), zoom: Math.max(m.getZoom(), 13), duration: 700 });
    if (!marker.getPopup()?.isOpen()) marker.togglePopup();
  }, [focusId, focusNonce]);

  // h-full, not `absolute inset-0`: MapLibre's own stylesheet sets
  // `.maplibregl-map { position: relative }` on this element the moment the
  // map is built, which has the same specificity as Tailwind's `absolute`
  // and lands later in the cascade. The element quietly stopped being
  // absolute, `inset-0` had nothing to act on, and the map collapsed to the
  // 300px MapLibre falls back to. The card around it has a definite height,
  // so this resolves against that.
  return <div ref={holder} className="h-full w-full" />;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
}

function popupHtml(p: MapPoint): string {
  const distance =
    p.miles === undefined
      ? ""
      : `<div class="map-popup-meta">${p.miles < 1 ? "under a mile" : `${p.miles.toFixed(1)} miles`} from the office</div>`;
  const link = p.href
    ? `<a class="map-popup-link" href="${escapeHtml(p.href)}">Open customer</a>`
    : "";
  return `
    <div class="map-popup-body">
      <div class="map-popup-title">${escapeHtml(p.label)}</div>
      <div class="map-popup-sub">${escapeHtml(p.sublabel)}</div>
      ${distance}
      ${link}
    </div>`;
}

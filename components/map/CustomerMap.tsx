"use client";

import { useEffect, useRef } from "react";
import "maplibre-gl/dist/maplibre-gl.css";
import type { Map as MapLibreMap, Marker, Popup } from "maplibre-gl";
import { useTheme } from "@/lib/theme-context";
import { driveEstimate } from "@/lib/geocode";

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
  /** Drives the pin's ring colour. "hq" is us; the rest are account states. */
  kind: "hq" | "open" | "suspended" | "terminated" | "other";
  /** Miles from the office, already worked out. */
  miles?: number;
  href?: string;
  /** The customer's square mark, where they have one. Initials otherwise. */
  logo?: string;
  /** Two letters, for when there is no mark. */
  initials: string;
  /**
   * The pin sits on the town, not the street, so the address text is too
   * vague to hand a maps app. Routing falls back to coordinates for these.
   */
  vague?: boolean;
  /** What the card shows under the name. Only filled rows are drawn. */
  details?: { label: string; value: string; tone?: "normal" | "warn" }[];
  /** The account's own word for its state: Open, Suspended, Terminate. */
  status?: string;
}

interface Props {
  points: MapPoint[];
  /** The office, so the rings have a centre. Null until it has been placed. */
  origin: { lat: number; lon: number; address?: string } | null;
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

/**
 * Repaint the basemap in the app's colours.
 *
 * Positron is a cool grey map and this is a warm off-white app, so dropping
 * one into the other looks like an embedded widget from somewhere else. The
 * values are read off the live stylesheet rather than written out here, so
 * the map follows the tokens: change --canvas in globals.css and the land
 * changes with it, in both modes, with nothing here to keep in step.
 *
 * Every layer is checked for before it is touched. These ids come from
 * somebody else's style file and can be renamed by them at any time; a
 * missing one should cost a slightly less tinted map, not an exception that
 * leaves the page blank.
 */
function paintLikeTheApp(m: MapLibreMap) {
  const css = getComputedStyle(document.documentElement);
  const token = (name: string, fallback: string) =>
    css.getPropertyValue(name).trim() || fallback;

  const canvas = token("--canvas", "#fcf7f4");
  const surface = token("--surface", "#ffffff");
  const sand = token("--surface-3", "#f5f0ed");
  const line = token("--line", "#ebe4e0");
  const lineStrong = token("--line-strong", "#d8d0cc");
  const fg = token("--fg", "#1a1614");
  const fgMuted = token("--fg-muted", "#6b625e");
  const water = token("--tint-cyan", "#e7f5fc");
  const waterInk = token("--ink-cyan", "#1d8fc4");

  const fills: [string, string][] = [
    ["park", sand],
    ["landuse_park", sand],
    ["landuse_residential", sand],
    ["landcover_wood", sand],
    ["building", line],
    ["water", water],
    ["aeroway-area", surface],
    ["road_area_pier", canvas],
  ];
  const lines: [string, string][] = [
    ["waterway", waterInk],
    ["highway_minor", line],
    ["highway_path", line],
    ["highway_major_casing", lineStrong],
    ["highway_major_inner", surface],
    ["highway_motorway_casing", lineStrong],
    ["highway_motorway_bridge_casing", lineStrong],
    ["railway", line],
    ["railway_transit", line],
    ["railway_service", line],
    ["boundary_2", lineStrong],
    ["boundary_3", lineStrong],
    ["boundary_state", lineStrong],
    ["boundary_country_z0-4", lineStrong],
    ["boundary_country_z5-", lineStrong],
    ["highway_motorway_inner", surface],
    ["highway_motorway_bridge_inner", surface],
    ["tunnel_motorway_casing", lineStrong],
    ["tunnel_motorway_inner", surface],
    ["railway_minor", line],
    ["road_pier", canvas],
  ];
  const labels: [string, string][] = [
    ["label_city", fg],
    ["label_city_capital", fg],
    ["label_town", fg],
    ["label_village", fgMuted],
    ["label_state", fgMuted],
    ["label_other", fgMuted],
    ["highway-name-major", fgMuted],
    ["highway-name-minor", fgMuted],
    ["highway-name-path", fgMuted],
    ["water_name_point_label", waterInk],
    ["water_name_line_label", waterInk],
    ["waterway_line_label", waterInk],
    ["airport", fgMuted],
    // The dark style is a different file with its own layer names for
    // the same things; both sets are listed and getLayer skips the half
    // that is not in the style currently loaded.
    ["place_city_large", fg],
    ["place_city", fg],
    ["place_town", fg],
    ["place_village", fgMuted],
    ["place_suburb", fgMuted],
    ["place_state", fgMuted],
    ["place_other", fgMuted],
    ["highway_name_motorway", fgMuted],
    ["highway_name_other", fgMuted],
    ["water_name", waterInk],
  ];

  // The property name is narrowed per layer type by MapLibre's types, and
  // this helper is deliberately generic across them; every call below pairs
  // a real layer with a property that layer has.
  const set = (id: string, prop: string, value: string) => {
    if (!m.getLayer(id)) return;
    try {
      m.setPaintProperty(id, prop as Parameters<typeof m.setPaintProperty>[1], value);
    } catch {
      /* the style changed shape under us; the map is still usable */
    }
  };

  if (m.getLayer("background")) set("background", "background-color", canvas);
  for (const [id, c] of fills) set(id, "fill-color", c);
  for (const [id, c] of lines) set(id, "line-color", c);
  for (const [id, c] of labels) {
    set(id, "text-color", c);
    // The stock halo is white, which disappears on the dark surface and
    // leaves place names unreadable over the land.
    set(id, "text-halo-color", canvas);
  }
}

const PIN_COLOR: Record<MapPoint["kind"], string> = {
  // Indigo, not the brand orange. Orange sits a hue away from the amber that
  // means Suspended, and on a 13px dot a hue is all there is to go on, so the
  // office read as a suspended customer. Nothing else on this page is indigo.
  hq: "var(--ink-indigo)",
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
      const { Map, NavigationControl, setWorkerUrl } = await import("maplibre-gl");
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
      // Record the theme the map is built with, here rather than on the theme
      // effect's first run: the map is created asynchronously, so that effect
      // usually runs first against a null map and returns before it can note
      // anything. Left to it, the first real theme change was read as the
      // first run and swallowed, and dark mode kept the light basemap.
      appliedTheme.current = dark ? "dark" : "light";
      const m = new Map({
        container: holder.current,
        style: dark ? STYLE.dark : STYLE.light,
        center: [-119.2376, 34.257], // Ventura, until the pins say otherwise
        zoom: 9,
        attributionControl: { compact: true },
      });
      created = m;
      m.addControl(new NavigationControl({ showCompass: false }), "top-right");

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
      m.on("style.load", () => {
        paintLikeTheApp(m);
        drawRings(m);
      });

      // Logos need room. A hundred and thirty of them at county zoom is a
      // heap of overlapping discs that shows nothing; the same pins as
      // small dots read as a distribution, which is what that zoom is for.
      // So the face of the pin appears at the zoom where it can be seen.
      const sizePins = () => {
        holder.current?.classList.toggle("map-compact-pins", m.getZoom() < 10.5);
      };
      m.on("zoom", sizePins);
      m.on("load", sizePins);
      sizePins();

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
    // null means the map has not been built yet; its creation records the
    // theme it was built with, so there is nothing to switch to.
    if (appliedTheme.current === null || appliedTheme.current === theme) return;
    appliedTheme.current = theme;
    // Markers are DOM nodes on top of the canvas, not part of the style, so
    // they survive this; the rings do not, and style.load puts them back.
    m.setStyle(theme === "dark" ? STYLE.dark : STYLE.light);
  }, [theme]);

  /**
   * One card at a time.
   *
   * Every marker owns its own popup, and MapLibre opens one without any
   * regard for the others, so clicking around the map built a pile of
   * overlapping cards with the earlier ones unreachable underneath. Walking
   * the markers is deliberate: tracking "the open one" in a ref drifts out
   * of step the moment anything closes a popup without going through us --
   * the close button and a click on the map both do.
   */
  function keepOnly(keep: Popup | null) {
    for (const mk of markers.current.values()) {
      const pop = mk.getPopup();
      if (pop && pop !== keep && pop.isOpen()) pop.remove();
    }
  }

  // ---- rings ---------------------------------------------------------------
  function drawRings(m: MapLibreMap) {
    const { origin: o, showRings: on } = latest.current;
    const css = getComputedStyle(document.documentElement);
    const ringInk = css.getPropertyValue("--brand").trim() || "#df3700";
    const ringHalo = css.getPropertyValue("--canvas").trim() || "#fcf7f4";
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
        "line-color": ringInk,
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
        "text-color": ringInk,
        // The halo has to be the land behind it, not white: on the dark
        // basemap a white halo draws a pale blob at every label, and the
        // rings repeat theirs the whole way round.
        "text-halo-color": ringHalo,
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
        if (p.logo) {
          const img = document.createElement("img");
          img.src = p.logo;
          img.alt = "";
          img.loading = "lazy";
          // A logo that 404s would otherwise leave an empty white disc with
          // no way to tell which customer it is.
          img.addEventListener("error", () => {
            img.remove();
            el.textContent = p.initials;
            el.classList.add("map-pin-initials");
          });
          el.appendChild(img);
        } else {
          el.textContent = p.initials;
          el.classList.add("map-pin-initials");
        }

        const popup = new Popup({
          offset: 14,
          closeButton: true,
          closeOnClick: true,
          maxWidth: "300px",
          className: "map-popup",
        }).setHTML(popupHtml(p, latest.current.origin));

        const marker = new Marker({ element: el })
          .setLngLat([p.lon, p.lat])
          .setPopup(popup)
          .addTo(m);

        // MapLibre has already toggled this marker's own popup by the time
        // this runs; what it does not do is close anybody else's, so three
        // clicks left three cards stacked on top of one another.
        el.addEventListener("click", () => {
          keepOnly(popup.isOpen() ? popup : null);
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
    // The same card whether it was reached from the list or from the map.
    keepOnly(marker.getPopup() ?? null);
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

/**
 * A link that opens the route, in the maps app the reader actually has.
 *
 * Apple Maps on Apple hardware, Google Maps everywhere else: an iPad given
 * a google.com/maps link opens a web map it cannot hand to CarPlay. Both
 * take the same pair of coordinates, so the route starts at the office
 * rather than wherever the phone currently is -- the distances on this page
 * are all measured from the office, and a link that quietly measured from
 * somewhere else would disagree with the card above it.
 */
function directionsUrl(
  from: { lat: number; lon: number; address?: string } | null | undefined,
  to: MapPoint,
): string {
  // An address in words, not a coordinate, wherever we have one worth using.
  //
  // Handed 34.2570469,-119.2375578 for the office, Google answered "Sanbell,
  // 1672 Donlon St" -- a neighbour. The coordinate is right (Nominatim put it
  // on 1445 Donlon Street's roof); Google simply snaps a bare point to the
  // nearest thing it knows, and what it knows there is somebody else. Given
  // the address it finds the address. Coordinates stay the fallback, for a
  // pin we only placed on a town centre and for a missing origin.
  const place = (text: string | undefined, lat: number, lon: number, vague?: boolean) =>
    !vague && text && text.trim() ? encodeURIComponent(text.trim()) : `${lat},${lon}`;

  const dest = place(to.sublabel, to.lat, to.lon, to.vague);
  const apple =
    typeof navigator !== "undefined" &&
    /iPad|iPhone|iPod|Macintosh/.test(navigator.userAgent);
  if (!from) {
    return apple
      ? `https://maps.apple.com/?daddr=${dest}&dirflg=d`
      : `https://www.google.com/maps/dir/?api=1&destination=${dest}&travelmode=driving`;
  }
  const origin = place(from.address, from.lat, from.lon);
  return apple
    ? `https://maps.apple.com/?saddr=${origin}&daddr=${dest}&dirflg=d`
    : `https://www.google.com/maps/dir/?api=1&origin=${origin}&destination=${dest}&travelmode=driving`;
}

function popupHtml(
  p: MapPoint,
  origin?: { lat: number; lon: number; address?: string } | null,
): string {
  // Built as a string because MapLibre owns this node: it is created, moved
  // and destroyed outside React, so there is no component to render into it.
  // Every value therefore goes through escapeHtml -- a company name with an
  // ampersand in it ("B & L Plumbing") is ordinary here, and a customer
  // record is not a place to trust that nothing ever contains a bracket.
  const mark = p.logo
    ? `<img class="map-popup-logo" src="${escapeHtml(p.logo)}" alt="" />`
    : `<span class="map-popup-logo map-popup-logo-initials">${escapeHtml(p.initials)}</span>`;

  const status = p.status
    ? `<span class="map-popup-status" data-state="${escapeHtml(p.kind)}">${escapeHtml(p.status)}</span>`
    : "";

  const distance =
    p.miles === undefined
      ? ""
      : `<span class="map-popup-distance">${
          p.miles < 1 ? "under a mile away" : `${p.miles.toFixed(1)} miles away`
        }</span>`;

  const drive =
    p.miles === undefined || p.kind === "hq" ? null : driveEstimate(p.miles);
  const driveChip = drive
    ? `<span class="map-popup-drive">${escapeHtml(drive)}</span>`
    : "";

  const rows = (p.details ?? [])
    .filter((d) => d.value.trim())
    .map(
      (d) => `<div class="map-popup-row">
          <span class="map-popup-key">${escapeHtml(d.label)}</span>
          <span class="map-popup-val${d.tone === "warn" ? " is-warn" : ""}">${escapeHtml(d.value)}</span>
        </div>`,
    )
    .join("");

  const link = p.href
    ? `<a class="map-popup-cta" href="${escapeHtml(p.href)}">View customer</a>`
    : "";

  // rel on a target=_blank link: without noopener the opened tab gets a
  // handle on this one through window.opener.
  const route =
    p.kind === "hq"
      ? ""
      : `<a class="map-popup-cta map-popup-cta-plain" href="${escapeHtml(
          directionsUrl(origin, p),
        )}" target="_blank" rel="noopener noreferrer">Directions</a>`;

  return `
    <div class="map-popup-body">
      <div class="map-popup-head">
        ${mark}
        <span class="map-popup-heading">
          <span class="map-popup-title">${escapeHtml(p.label)}</span>
          <span class="map-popup-sub">${escapeHtml(p.sublabel)}</span>
        </span>
      </div>
      <div class="map-popup-chips">${status}${distance}${driveChip}</div>
      ${rows ? `<div class="map-popup-rows">${rows}</div>` : ""}
      ${link || route ? `<div class="map-popup-actions">${link}${route}</div>` : ""}
    </div>`;
}

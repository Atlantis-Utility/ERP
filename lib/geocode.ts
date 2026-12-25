/**
 * Turning a street address into a position, once.
 *
 * Nominatim is OpenStreetMap's own geocoder: free, no key, and no account to
 * create. What it asks in return is that you stay under one request a second,
 * identify your software, and cache what it tells you rather than asking the
 * same question twice. All three are honoured here -- the caching in
 * customer_locations, the rest below.
 *
 * It is deliberately not asked anything at page-load time. Every call in this
 * file happens inside the nightly cron, against the handful of customers
 * whose address has appeared or changed since the last run.
 */

const ENDPOINT = "https://nominatim.openstreetmap.org/search";

/**
 * Who we say we are. A product name and nothing else: Nominatim asks for a
 * way to contact the operator of a busy client, but we are a few dozen
 * requests a night from one company, and an employee's email address is not
 * ours to hand to a third party.
 */
const USER_AGENT = "AtlantisERP/1.0 (internal customer map; low volume)";

/** Their rule is one call a second. This leaves a margin. */
const MIN_GAP_MS = 1_200;

let lastCallAt = 0;

async function pace(): Promise<void> {
  const wait = lastCallAt + MIN_GAP_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCallAt = Date.now();
}

export type GeoPrecision = "rooftop" | "street" | "locality" | "manual";

export interface GeoResult {
  lat: number;
  lon: number;
  matched: string;
  precision: GeoPrecision;
}

/**
 * The address as typed, minus the parts a geocoder chokes on.
 *
 * "1445 Donlon St, Suite 14, Ventura, CA 93003" fails outright with the suite
 * in it and resolves to the building without -- a suite is a floor plan, not
 * a place on the earth, and no map has it. Same for unit, building, floor and
 * a bare "#14".
 */
export function withoutSuite(address: string): string {
  return address
    .replace(/,?\s*\b(?:suite|ste\.?|unit|apt\.?|bldg\.?|building|floor|fl\.?|rm\.?|room)\s*#?\s*[\w-]+/gi, "")
    .replace(/,?\s*#\s*[\w-]+/g, "")
    .replace(/\s{2,}/g, " ")
    .replace(/\s*,\s*,+/g, ",")
    .replace(/^[\s,]+|[\s,]+$/g, "");
}

/**
 * The same address, cut back to town and state.
 *
 * The last resort when a street cannot be found -- several of ours are
 * descriptions rather than addresses ("Edwards Ranch Rd (off Hwy 126), Santa
 * Paula, CA 93060"), and a pin on the right town is far more use than no pin.
 * The caller records that it had to come to this, so the map can say so.
 */
export function localityOnly(address: string): string {
  const parts = withoutSuite(address)
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  // Keep the last two or three pieces: "..., Santa Paula, CA 93060".
  return parts.slice(-(parts.length >= 3 ? 2 : 1)).join(", ");
}

/**
 * What the address is, reduced to something comparable.
 *
 * Only used to notice that an address has changed since we last placed it, so
 * punctuation and case must not count: re-geocoding 146 customers because
 * somebody tidied a comma would be rude to a free service.
 */
export function addressKey(address: string): string {
  return address.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

interface NominatimRow {
  lat?: string;
  lon?: string;
  display_name?: string;
  addresstype?: string;
  class?: string;
  type?: string;
}

async function ask(query: string): Promise<NominatimRow | null> {
  await pace();
  const url = new URL(ENDPOINT);
  url.searchParams.set("format", "json");
  url.searchParams.set("limit", "1");
  url.searchParams.set("countrycodes", "us");
  url.searchParams.set("q", query);

  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Nominatim ${res.status} for ${query}`);
  const rows = (await res.json()) as NominatimRow[];
  return rows[0] ?? null;
}

function precisionOf(row: NominatimRow, usedLocalityOnly: boolean): GeoPrecision {
  if (usedLocalityOnly) return "locality";
  const t = `${row.addresstype ?? ""} ${row.type ?? ""}`.toLowerCase();
  if (/\b(house|building|place)\b/.test(t)) return "rooftop";
  if (/\b(road|street|highway)\b/.test(t)) return "street";
  // Nominatim answered, but with a town or a county rather than an address.
  if (/\b(city|town|village|hamlet|suburb|county|administrative|postcode)\b/.test(t)) return "locality";
  return "street";
}

/**
 * Place one address, trying progressively less of it.
 *
 * Full string first, then without the suite, then the town. Returns null only
 * when even the town could not be found, which in practice means the address
 * field holds something that is not an address.
 */
export async function geocodeAddress(address: string): Promise<GeoResult | null> {
  const trimmed = address.trim();
  if (!trimmed) return null;

  const attempts: { query: string; locality: boolean }[] = [];
  const stripped = withoutSuite(trimmed);
  // Only try the raw string when stripping changed it; otherwise it is the
  // same request twice and a wasted second of somebody else's server.
  if (stripped !== trimmed) attempts.push({ query: trimmed, locality: false });
  attempts.push({ query: stripped, locality: false });
  const town = localityOnly(trimmed);
  if (town && town !== stripped) attempts.push({ query: town, locality: true });

  for (const attempt of attempts) {
    const row = await ask(attempt.query);
    if (!row?.lat || !row?.lon) continue;
    const lat = Number(row.lat);
    const lon = Number(row.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    return {
      lat,
      lon,
      matched: row.display_name ?? attempt.query,
      precision: precisionOf(row, attempt.locality),
    };
  }
  return null;
}

/** Miles between two points, for "how far away is this customer". */
export function milesBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const R = 3958.7613; // mean radius of the earth, in miles
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/**
 * Roughly how long the drive is.
 *
 * This is an estimate and is labelled as one on the card. We have the
 * straight line between two points and nothing else: no routing service is
 * called, because one more paid dependency to answer "about twenty minutes"
 * is not worth it when the Directions link gives the real figure, with
 * traffic, in one tap.
 *
 * Both the detour the roads add and the speed they allow depend on how far
 * you are going: a two-mile trip across Ventura is all junctions and takes a
 * crooked route, a three-hundred-mile one is the 101 and nearly a straight
 * line. The bands below are calibrated against real routes -- Ventura to
 * Santa Barbara, to Camarillo, and to Walnut Creek, the furthest customer --
 * and land within a few minutes of each. Returned as null under a mile,
 * where any number would be noise.
 */
export function driveEstimate(miles: number): string | null {
  if (miles < 1) return null;
  const [detour, mph] =
    miles < 5 ? [1.3, 24] : miles < 20 ? [1.25, 42] : miles < 60 ? [1.2, 50] : [1.15, 60];
  const mins = Math.round(((miles * detour) / mph) * 60);
  if (mins < 60) return `~${Math.max(mins, 3)} min drive`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `~${h} hr ${m} min drive` : `~${h} hr drive`;
}


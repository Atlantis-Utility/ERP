import { createServiceRoleClient } from "./supabase/server";
import { addressKey, geocodeAddress, type GeoPrecision } from "./geocode";

/**
 * Placing every customer on the map, and then not doing it again.
 *
 * The expensive thing here is somebody else's patience: Nominatim is free and
 * asks for one request a second, so 146 addresses is nearly three minutes of
 * their server. That is fine once. It would not be fine nightly, and it would
 * be indefensible on every page load.
 *
 * So the job only looks at what has changed. A customer already in
 * customer_locations whose address still hashes the same is skipped without a
 * single request leaving the building; on a quiet night this run makes zero
 * calls and finishes instantly.
 */

export interface GeocodeRunResult {
  /** Customers with an address on file. */
  withAddress: number;
  /** Already placed and unchanged, so not asked about again. */
  upToDate: number;
  placed: number;
  /** Address on file, but even the town could not be found. */
  unplaceable: number;
  /** Ran out of time before reaching these; the next run picks them up. */
  deferred: number;
  failures: string[];
  notes: string[];
}

interface ProfileRow {
  customer_id: string;
  address: string | null;
}

interface LocationRow {
  customer_id: string;
  address_hash: string;
}

/**
 * Vercel caps a function at 300s and the pace is ~1.2s a request, so a first
 * run cannot place all 146 in one go. It does as many as fit and stops
 * cleanly; the rest are `deferred` and the next run continues. Nothing is
 * lost either way, because each placement is written as it is made.
 */
const BUDGET_MS = 240_000;

export async function geocodeCustomers(opts: { limit?: number } = {}): Promise<GeocodeRunResult> {
  const startedAt = Date.now();
  const db = createServiceRoleClient();
  const result: GeocodeRunResult = {
    withAddress: 0,
    upToDate: 0,
    placed: 0,
    unplaceable: 0,
    deferred: 0,
    failures: [],
    notes: [],
  };

  const { data: profileData, error: profileError } = await db
    .from("customer_profiles")
    .select("customer_id, address");
  // A PostgREST error hands back data: null, and `?? []` would turn a broken
  // query into "no customers have an address" -- a clean run that placed
  // nobody. Say so instead.
  if (profileError) throw new Error(`customer_profiles: ${profileError.message}`);

  const profiles = ((profileData ?? []) as ProfileRow[]).filter(
    (p) => (p.address ?? "").trim().length > 0,
  );
  result.withAddress = profiles.length;

  const { data: locationData, error: locationError } = await db
    .from("customer_locations")
    .select("customer_id, address_hash");
  if (locationError) throw new Error(`customer_locations: ${locationError.message}`);

  const placedHash = new Map<string, string>();
  for (const row of (locationData ?? []) as LocationRow[]) {
    placedHash.set(row.customer_id, row.address_hash);
  }

  const todo = profiles.filter((p) => placedHash.get(p.customer_id) !== addressKey(p.address!));
  result.upToDate = profiles.length - todo.length;

  const limit = opts.limit ?? todo.length;
  const slice = todo.slice(0, limit);
  result.deferred = todo.length - slice.length;

  for (let i = 0; i < slice.length; i++) {
    const profile = slice[i];
    if (Date.now() - startedAt > BUDGET_MS) {
      result.deferred += slice.length - i;
      result.notes.push(
        `Stopped after ${i} of ${slice.length} to stay inside the function's time limit. The next run continues where this one left off.`,
      );
      break;
    }

    const address = profile.address!.trim();
    try {
      const hit = await geocodeAddress(address);
      if (!hit) {
        result.unplaceable++;
        result.failures.push(`${profile.customer_id}: nothing found for "${address}"`);
        continue;
      }
      const { error } = await db.from("customer_locations").upsert(
        {
          customer_id: profile.customer_id,
          lat: hit.lat,
          lon: hit.lon,
          matched: hit.matched,
          precision: hit.precision satisfies GeoPrecision,
          source: "nominatim",
          address_hash: addressKey(address),
          geocoded_at: new Date().toISOString(),
        },
        { onConflict: "customer_id" },
      );
      if (error) throw new Error(error.message);
      result.placed++;
    } catch (err) {
      // One bad address, or one hiccup upstream, should not cost the other
      // 145 their pins. Record it and carry on; the next run retries it,
      // because nothing was written and the hash still will not match.
      result.failures.push(
        `${profile.customer_id}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  if (result.placed === 0 && result.deferred === 0 && result.failures.length === 0) {
    result.notes.push("Every customer with an address is already on the map.");
  }
  return result;
}

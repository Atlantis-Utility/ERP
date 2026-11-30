import type { SupabaseClient } from "@supabase/supabase-js";
import type { PortalCustomer } from "./ringlogix-portal";
import { getPortalCustomers, isPortalConfigured } from "./ringlogix-portal";
import { readCachedCustomers, replaceCachedCustomers } from "./db/ringlogix-customers";
import { runFresh } from "./ringlogix-fresh";

/**
 * Where the customer list comes from, and how old it is allowed to be.
 *
 * The list is scraped from the reseller portal, which is a slow human web
 * session (~6.6s cold), so it is mirrored into Supabase by a nightly cron.
 * The route used to read that mirror and stop there: `if (cached.length > 0)
 * return cached`. With no staleness check at all, a cron that stops running
 * is invisible - the page keeps serving whatever it last wrote, forever,
 * looking perfectly healthy.
 *
 * It did stop. On 2026-11-30 the mirror was serving a snapshot from
 * 2026-11-23: 181 hours old, on a page nobody had reason to distrust.
 *
 * So the mirror is now a head start, not the source of truth. Past
 * STALE_MS the portal is asked again and the mirror is rewritten, which
 * means a dead cron costs fifteen minutes of staleness instead of a week,
 * and fixes itself the moment somebody opens the page.
 */
const STALE_MS = 15 * 60_000;

export interface CustomerSource {
  customers: PortalCustomer[];
  /** live = just scraped, cache = fresh mirror, stale = portal failed, this is all we have. */
  source: "live" | "cache" | "stale";
  syncedAt: string | null;
  ageMs: number | null;
}

export async function currentPortalCustomers(
  supabase: SupabaseClient | null,
  fresh: boolean,
): Promise<CustomerSource> {
  let cached: PortalCustomer[] = [];
  let syncedAt: string | null = null;
  let ageMs: number | null = null;

  if (supabase) {
    try {
      const got = await readCachedCustomers(supabase);
      cached = got.customers;
      syncedAt = got.syncedAt;
      if (syncedAt) ageMs = Date.now() - Date.parse(syncedAt);
    } catch {
      // A mirror we cannot read is a mirror we do not have.
    }
  }

  const usable = cached.length > 0 && ageMs !== null && ageMs < STALE_MS;
  if (usable && !fresh) {
    return { customers: cached, source: "cache", syncedAt, ageMs };
  }

  if (!isPortalConfigured()) {
    // Nothing to scrape with. Stale beats a blank page.
    return { customers: cached, source: "stale", syncedAt, ageMs };
  }

  try {
    // Not runFresh(true): getPortalCustomers keeps its own ten-minute memo,
    // and bypassing it here would mean a full portal login on every request
    // once the mirror goes stale. `fresh` is the caller explicitly polling.
    const live = await runFresh(fresh, () => getPortalCustomers());

    if (supabase && live.length > 0) {
      try {
        // Rewrite the mirror on the way past. This is what makes a dead
        // cron self-healing rather than merely survivable.
        const written = await replaceCachedCustomers(supabase, live);
        syncedAt = written.syncedAt;
        ageMs = 0;
      } catch {
        // Serving the right answer matters more than recording it.
      }
    }
    return { customers: live, source: "live", syncedAt, ageMs };
  } catch (err) {
    // The portal is down or refusing. An old list is far better than an
    // error page for something nobody can act on anyway.
    if (cached.length > 0) return { customers: cached, source: "stale", syncedAt, ageMs };
    throw err;
  }
}

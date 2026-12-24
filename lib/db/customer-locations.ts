"use client";

import { supabase } from "../supabase/client";
import type { GeoPrecision } from "../geocode";

// Coordinates for a customer, written by the nightly geocode cron and read
// from the browser by the map. Requires supabase/migration-customer-locations.sql.
const TABLE = "customer_locations";

export interface CustomerLocation {
  customerId: string;
  lat: number;
  lon: number;
  /** What the geocoder matched, in its own words. */
  matched: string;
  precision: GeoPrecision;
  geocodedAt: string;
}

interface Row {
  customer_id: string;
  lat: number;
  lon: number;
  matched: string | null;
  precision: string | null;
  geocoded_at: string;
}

function fromRow(r: Row): CustomerLocation {
  return {
    customerId: r.customer_id,
    lat: r.lat,
    lon: r.lon,
    matched: r.matched ?? "",
    precision: (r.precision ?? "street") as GeoPrecision,
    geocodedAt: r.geocoded_at,
  };
}

/**
 * Every placed customer.
 *
 * One select, no pagination: there are 207 accounts and PostgREST cuts a
 * select off at 1000 rows without saying so. Same note as
 * listCustomerProfiles next door -- fine now, a silent lie at five times the
 * size.
 */
export async function listCustomerLocations(): Promise<CustomerLocation[]> {
  const { data, error } = await supabase.from(TABLE).select("*");
  if (error) throw error;
  return ((data ?? []) as Row[]).map(fromRow);
}

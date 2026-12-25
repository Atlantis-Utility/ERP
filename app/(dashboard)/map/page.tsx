"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import Header from "@/components/layout/Header";
import CustomerMap, { type MapPoint } from "@/components/map/CustomerMap";
import { useAuth } from "@/lib/auth-context";
import { useToast } from "@/lib/toast";
import { getErrorMessage } from "@/lib/utils";
import { listCustomerProfiles, type CustomerProfileOverlay } from "@/lib/db/customer-profiles";
import { listCustomerLocations, type CustomerLocation } from "@/lib/db/customer-locations";
import { customerStatusKey, balanceAmount, type CustomerStatusKey } from "@/lib/customer-status";
import { customerMarkSrc } from "@/lib/customer-logos";
import { formatPhone } from "@/lib/utils";
import { milesBetween, driveEstimate as drive } from "@/lib/geocode";
import type { PortalCustomer } from "@/lib/ringlogix-portal";
import { Search, MapPin, Crosshair, RefreshCw, AlertCircle, Building2, Car } from "lucide-react";

/**
 * Where our customers actually are.
 *
 * The customer list answers "who", and has done for a year; it has never
 * answered "where" in a form anybody can act on. A column of street addresses
 * does not tell you that eleven accounts sit within a mile of each other in
 * Oxnard, or that one is two hours up the coast -- and those are the facts
 * that decide whether a site visit is an afternoon or a day.
 *
 * Nothing here is fetched from a mapping service at render time. The
 * coordinates come from our own customer_locations table, geocoded once by
 * the nightly cron; only the background tiles are somebody else's.
 */

/** The office. Looked up by account id, because it is one of our own customers. */
const HQ_CUSTOMER_ID = "277215";

type Filter = "all" | CustomerStatusKey;

const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "open", label: "Open" },
  { key: "suspended", label: "Suspended" },
  { key: "terminated", label: "Terminated" },
];

interface Placed {
  id: string;
  company: string;
  status: string;
  statusKey: CustomerStatusKey;
  address: string;
  phone: string;
  balance: string;
  isp: string;
  website: string;
  lat: number;
  lon: number;
  miles: number | undefined;
  precision: CustomerLocation["precision"];
}

/** The company's initials, for a pin with no logo. Same rule as the list. */
function initials(name: string): string {
  const words = name.replace(/[^A-Za-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  if (!words.length) return "?";
  return (words[0][0] + (words[1]?.[0] ?? "")).toUpperCase();
}

export default function MapPage() {
  const { authUser } = useAuth();
  const toast = useToast();

  const [customers, setCustomers] = useState<PortalCustomer[]>([]);
  const [profiles, setProfiles] = useState<CustomerProfileOverlay[]>([]);
  const [locations, setLocations] = useState<CustomerLocation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("open");
  const [showRings, setShowRings] = useState(true);
  const [focus, setFocus] = useState<{ id: string; nonce: number }>({ id: "", nonce: 0 });
  const [placing, setPlacing] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [res, profileRows, locationRows] = await Promise.all([
        fetch("/api/ringlogix/customers"),
        listCustomerProfiles(),
        listCustomerLocations(),
      ]);
      if (!res.ok) throw new Error((await res.json()).error ?? "Could not load customers");
      const body = await res.json();
      setCustomers(Array.isArray(body) ? body : (body.data ?? []));
      setProfiles(profileRows);
      setLocations(locationRows);
    } catch (e) {
      setError(getErrorMessage(e, "Could not load the map"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    // queueMicrotask keeps the first setState out of the effect body, which
    // the React Compiler lint treats as an error (set-state-in-effect).
    queueMicrotask(() => { if (!cancelled) void load(); });
    return () => { cancelled = true; };
  }, [load]);

  const addressById = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of profiles) if (p.address.trim()) m.set(p.customerId, p.address.trim());
    return m;
  }, [profiles]);

  const profileById = useMemo(
    () => new Map(profiles.map((p) => [p.customerId, p])),
    [profiles],
  );

  const origin = useMemo(() => {
    const hq = locations.find((l) => l.customerId === HQ_CUSTOMER_ID);
    if (!hq) return null;
    // The address in words goes with the coordinate: a maps app handed a bare
    // point picks whichever business it knows nearest to it, which next door
    // to us is not us.
    return { lat: hq.lat, lon: hq.lon, address: addressById.get(HQ_CUSTOMER_ID) };
  }, [locations, addressById]);

  /** Every customer we have a position for, with the office measured from. */
  const placed = useMemo<Placed[]>(() => {
    const byId = new Map(locations.map((l) => [l.customerId, l]));
    const rows: Placed[] = [];
    for (const c of customers) {
      const loc = byId.get(c.id);
      if (!loc) continue;
      const profile = profileById.get(c.id);
      rows.push({
        id: c.id,
        company: c.company,
        status: c.status,
        statusKey: customerStatusKey(c.status),
        address: addressById.get(c.id) ?? loc.matched,
        phone: c.phone ?? "",
        balance: c.balance ?? "",
        isp: profile?.isp ?? "",
        website: profile?.website ?? "",
        lat: loc.lat,
        lon: loc.lon,
        miles: origin ? milesBetween(origin, loc) : undefined,
        precision: loc.precision,
      });
    }
    return rows.sort((a, b) => (a.miles ?? 1e9) - (b.miles ?? 1e9));
  }, [customers, locations, addressById, profileById, origin]);

  /** Customers with an address on file that nothing has placed yet. */
  const awaitingPlacement = useMemo(() => {
    const placedIds = new Set(locations.map((l) => l.customerId));
    return customers.filter((c) => addressById.has(c.id) && !placedIds.has(c.id)).length;
  }, [customers, locations, addressById]);

  /** Customers with no address typed in at all -- nothing can place these. */
  const withoutAddress = useMemo(
    () => customers.filter((c) => !addressById.has(c.id)).length,
    [customers, addressById],
  );

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return placed.filter((p) => {
      if (filter !== "all" && p.statusKey !== filter) return false;
      if (!q) return true;
      return (
        p.company.toLowerCase().includes(q) ||
        p.address.toLowerCase().includes(q) ||
        p.id.includes(q)
      );
    });
  }, [placed, filter, query]);

  const points = useMemo<MapPoint[]>(() => {
    const pins: MapPoint[] = visible.map((p) => {
      // What is worth reading before deciding to open the record. Phone
      // first, because the usual reason to look a customer up on a map is
      // to ring them about getting there. A balance only earns a row when
      // money is actually owed -- a zero on every card is noise.
      const owed = balanceAmount(p.balance);
      return {
        id: p.id,
        label: p.company,
        sublabel: p.address,
        lat: p.lat,
        lon: p.lon,
        kind: p.statusKey,
        miles: p.miles,
        href: `/customers/${p.id}`,
        logo: customerMarkSrc(p.id),
        initials: initials(p.company),
        vague: p.precision === "locality",
        status: p.status,
        details: [
          { label: "Phone", value: p.phone ? formatPhone(p.phone) : "" },
          { label: "Internet", value: p.isp },
          { label: "Website", value: p.website },
          ...(owed > 0
            ? [{ label: "Owes", value: `$${owed.toFixed(2)}`, tone: "warn" as const }]
            : []),
          ...(p.precision === "locality"
            ? [{ label: "Pin", value: "Town centre, not the street" }]
            : []),
        ],
      };
    });
    // The office is always drawn, whatever the filter says: it is the thing
    // every distance on this page is measured from, so hiding it would leave
    // the rings centred on nothing.
    if (origin && !pins.some((p) => p.id === HQ_CUSTOMER_ID)) {
      pins.push({
        id: HQ_CUSTOMER_ID,
        label: "Atlantis Utility",
        sublabel: addressById.get(HQ_CUSTOMER_ID) ?? "Our office",
        lat: origin.lat,
        lon: origin.lon,
        kind: "hq",
        logo: customerMarkSrc(HQ_CUSTOMER_ID),
        initials: "AU",
        status: "Our office",
      });
    } else if (origin) {
      const i = pins.findIndex((p) => p.id === HQ_CUSTOMER_ID);
      pins[i] = {
        ...pins[i],
        kind: "hq",
        label: "Atlantis Utility",
        status: "Our office",
        miles: undefined,
      };
    }
    return pins;
  }, [visible, origin, addressById]);

  const stats = useMemo(() => {
    const measured = placed.filter((p) => p.id !== HQ_CUSTOMER_ID && p.miles !== undefined);
    const within25 = measured.filter((p) => p.miles! <= 25).length;
    const furthest = measured.reduce<Placed | null>(
      (best, p) => (!best || p.miles! > best.miles! ? p : best),
      null,
    );
    const towns = new Set(
      placed.map((p) => {
        const parts = p.address.split(",").map((s) => s.trim());
        return parts.length >= 2 ? parts[parts.length - 2] : parts[0];
      }),
    );
    return { within25, furthest, towns: towns.size, measured: measured.length };
  }, [placed]);

  async function placeMissing() {
    setPlacing(true);
    try {
      const res = await fetch("/api/cron/geocode-customers");
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Could not place them");
      const parts = [`Placed ${body.placed}`];
      if (body.deferred) parts.push(`${body.deferred} left for the next run`);
      if (body.unplaceable) parts.push(`${body.unplaceable} could not be found`);
      toast.success(parts.join(" · "));
      setLocations(await listCustomerLocations());
    } catch (e) {
      toast.error(getErrorMessage(e, "Could not place them"));
    } finally {
      setPlacing(false);
    }
  }

  const subtitle = loading
    ? "Reading the customer list"
    : `${placed.length} of ${customers.length} customers placed` +
      (stats.towns ? ` across ${stats.towns} towns` : "");

  return (
    <div className="flex flex-col h-[calc(100vh-150px)] min-h-[560px]">
      <Header
        title="Map"
        subtitle={subtitle}
        compact
        actions={
          <>
            <button
              type="button"
              onClick={() => setShowRings((v) => !v)}
              className={`btn btn-sm ${showRings ? "btn-tinted" : "btn-secondary"}`}
              title="Draw 10, 25 and 50 mile rings around the office"
            >
              <Crosshair className="w-3.5 h-3.5" />
              Distance rings
            </button>
            {authUser?.isAdmin && awaitingPlacement > 0 && (
              <button
                type="button"
                onClick={placeMissing}
                disabled={placing}
                className="btn btn-sm btn-primary"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${placing ? "animate-spin" : ""}`} />
                {placing ? "Placing…" : `Place ${awaitingPlacement} more`}
              </button>
            )}
          </>
        }
      />

      {error && (
        <div className="mb-3 flex items-start gap-2 rounded-lg border border-line bg-tint-rose px-3 py-2 text-[13px] text-ink-rose">
          <AlertCircle className="w-4 h-4 shrink-0 mt-px" />
          <span>{error}</span>
        </div>
      )}

      {/* The legend reads across the top rather than floating over the map:
          as an overlay it sat on the north-west corner of the view, which on
          this map is the sea off Ventura on some screens and three customers
          in Santa Barbara on others. */}
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-xl border border-line bg-surface px-3 py-2 text-[12.5px] text-fg-muted">
        <span className="flex items-center gap-1.5 font-semibold text-fg">
          <Building2 className="w-3.5 h-3.5" style={{ color: "var(--ink-indigo)" }} />
          Atlantis Utility
        </span>
        <span className="flex items-center gap-1.5">
          <i className="w-2 h-2 rounded-full" style={{ background: "var(--ink-green)" }} />
          Open
        </span>
        <span className="flex items-center gap-1.5">
          <i className="w-2 h-2 rounded-full" style={{ background: "var(--ink-amber)" }} />
          Suspended
        </span>
        <span className="flex items-center gap-1.5">
          <i className="w-2 h-2 rounded-full" style={{ background: "var(--ink-slate)" }} />
          Terminated
        </span>
        {stats.measured > 0 && (
          <>
            <span className="hidden sm:inline h-3.5 w-px bg-line" aria-hidden />
            <span>
              <span className="font-semibold text-fg tabular-nums">{stats.within25}</span> within 25
              miles
            </span>
            {stats.furthest && (
              <span>
                Furthest{" "}
                <span className="font-semibold text-fg tabular-nums">
                  {Math.round(stats.furthest.miles!)} mi
                </span>
                , {stats.furthest.company}
              </span>
            )}
          </>
        )}
      </div>

      <div className="grid gap-3 lg:grid-cols-[320px_1fr] flex-1 min-h-0">
        {/* ── the list ─────────────────────────────────────────────────── */}
        <div className="card flex flex-col min-h-0 overflow-hidden">
          <div className="p-3 border-b border-line space-y-2.5">
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-subtle pointer-events-none" />
              <input
                className="input pl-8"
                placeholder="Search name, street or town"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <div className="segmented" role="tablist">
              {FILTERS.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  role="tab"
                  aria-selected={filter === f.key}
                  onClick={() => setFilter(f.key)}
                  className="segmented-item"
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto">
            {loading ? (
              <p className="p-4 text-[13px] text-fg-muted">Loading the map…</p>
            ) : visible.length === 0 ? (
              <p className="p-4 text-[13px] text-fg-muted">
                Nothing matches. {placed.length === 0 && "No customer has been placed yet."}
              </p>
            ) : (
              <ul>
                {visible.map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      onClick={() => setFocus((f) => ({ id: p.id, nonce: f.nonce + 1 }))}
                      className="w-full text-left px-3 py-2.5 border-b border-line-soft hover:bg-surface-3 transition-colors"
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-[13px] font-medium text-fg truncate">{p.company}</span>
                        {p.miles !== undefined && p.id !== HQ_CUSTOMER_ID && (
                          <span className="text-[12px] text-fg-muted tabular-nums shrink-0">
                            {p.miles < 1 ? "<1 mi" : `${Math.round(p.miles)} mi`}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-fg-muted">
                        <MapPin className="w-3 h-3 shrink-0" />
                        <span className="truncate">{p.address}</span>
                      </div>
                      {/* The mileage is already in the column on the right, so
                          this line carries only what that column cannot: how
                          long the drive actually takes. */}
                      {p.id !== HQ_CUSTOMER_ID && p.miles !== undefined && drive(p.miles) && (
                        <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-fg-subtle">
                          <Car className="w-3 h-3 shrink-0" />
                          <span>{drive(p.miles)} from the office</span>
                        </div>
                      )}
                      {p.precision === "locality" && (
                        <span className="mt-1 inline-block badge badge-amber">
                          Town centre, not the street
                        </span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {!loading && (withoutAddress > 0 || awaitingPlacement > 0) && (
            <div className="px-3 py-2 border-t border-line text-[12px] text-fg-muted">
              {awaitingPlacement > 0 && (
                <div>{awaitingPlacement} have an address but no position yet.</div>
              )}
              {withoutAddress > 0 && (
                <div>
                  {withoutAddress} have no address on file, so nothing can place them.{" "}
                  <Link href="/customers" className="text-brand-strong hover:underline">
                    Customers
                  </Link>
                </div>
              )}
            </div>
          )}
        </div>

        {/* ── the map ──────────────────────────────────────────────────── */}
        <div className="card relative overflow-hidden min-h-[420px]">
          <CustomerMap
            points={points}
            origin={origin}
            focusId={focus.id || null}
            focusNonce={focus.nonce}
            showRings={showRings}
            onSelect={(id) => setFocus((f) => ({ id, nonce: f.nonce + 1 }))}
          />
        </div>
      </div>
    </div>
  );
}

"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Keeps a page current by asking again.
 *
 * RingLogix has no webhooks and no event stream, so there is nothing to
 * subscribe to: "live" here means polling, and this is the honest version
 * of it - a visible age, a pause, and a cadence matched to what the page
 * costs to refresh.
 *
 * Extracted from the customer detail page, which grew the first copy. Six
 * more pages needed the same thing and six more copies of a poll loop is
 * how cadences quietly drift apart and one of them ends up hammering a
 * PBX nobody is watching.
 *
 * Three things it does that a bare setInterval does not:
 *
 *  - skips a tick that arrives while the previous one is still running,
 *    rather than queueing it. A slow refresh must not stack.
 *  - catches up the moment the tab comes back to the front, so a laptop
 *    that was asleep does not show yesterday's numbers until the next tick.
 *  - never sets state before its first await, which the React Compiler
 *    lint (react-hooks/set-state-in-effect) treats as an error.
 */
export interface LiveRefresh {
  /** Whether the automatic poll is running. */
  live: boolean;
  /** A refresh is in flight right now. */
  refreshing: boolean;
  /** Seconds since the last successful refresh, for the label. */
  agoSec: number;
  toggle: () => void;
  /** Refresh now, always bypassing any server-side cache. */
  refreshNow: () => void;
  /** Call when an initial load finishes, so the age starts from the data. */
  markRefreshed: () => void;
}

export function useLiveRefresh(opts: {
  intervalMs: number;
  onRefresh: (fresh: boolean) => Promise<void>;
  /**
   * Whether the automatic poll asks the server to bypass its cache.
   *
   * False for anything backed by the reseller portal: that is a scraped
   * human web session costing ~6.6s per login, and forcing one every
   * minute per open tab is a good way to get the account locked. Those
   * pages let the server's own freshness policy decide
   * (lib/ringlogix-customer-source.ts) and keep the bypass for the manual
   * refresh button.
   */
  freshOnPoll?: boolean;
}): LiveRefresh {
  const { intervalMs, onRefresh, freshOnPoll = true } = opts;

  const [live, setLive] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshedAt, setRefreshedAt] = useState<number>(() => Date.now());
  const [clock, setClock] = useState<number>(() => Date.now());
  const [nonce, setNonce] = useState(0);

  // Refs, not state: a tick must not be able to see a stale value of any
  // of these, and changing them must not cause a render.
  const inFlight = useRef(false);
  const manual = useRef(false);
  const handler = useRef(onRefresh);

  // Kept current without making the poll effect depend on a function
  // identity that changes every render.
  useEffect(() => {
    handler.current = onRefresh;
  });

  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => setNonce((n) => n + 1), intervalMs);
    return () => clearInterval(timer);
  }, [live, intervalMs]);

  // Only the "updated 12s ago" label. Separate from the poll deliberately:
  // a second hand must never cost a request.
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    function wake() {
      if (document.visibilityState === "visible") setNonce((n) => n + 1);
    }
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    return () => {
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
    };
  }, []);

  useEffect(() => {
    // Tick zero is the mount. The page has just loaded its own data and
    // fetching it again on arrival would double the cost of opening it.
    if (nonce === 0) return;
    if (inFlight.current) return;
    inFlight.current = true;
    const wasManual = manual.current;
    manual.current = false;
    let cancelled = false;
    (async () => {
      setRefreshing(true);
      try {
        await handler.current(wasManual || freshOnPoll);
        if (!cancelled) setRefreshedAt(Date.now());
      } catch {
        // A failed poll leaves the last good data on screen; the age label
        // keeps counting, which is how it becomes visible.
      } finally {
        inFlight.current = false;
        if (!cancelled) setRefreshing(false);
      }
    })();
    return () => { cancelled = true; };
  }, [nonce, freshOnPoll]);

  const toggle = useCallback(() => setLive((v) => !v), []);
  const refreshNow = useCallback(() => {
    manual.current = true;
    setNonce((n) => n + 1);
  }, []);
  const markRefreshed = useCallback(() => setRefreshedAt(Date.now()), []);

  return {
    live,
    refreshing,
    agoSec: Math.max(0, Math.round((clock - refreshedAt) / 1000)),
    toggle,
    refreshNow,
    markRefreshed,
  };
}

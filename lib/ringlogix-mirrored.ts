import { NextResponse, after } from "next/server";
import { mirrorKey, readMirror, writeMirror } from "./db/ringlogix-mirror";

/**
 * Serve the saved copy, refresh it behind the response.
 *
 * The rule, in the order it is applied:
 *
 *   fresh=1          ask RingLogix, save the answer, return it
 *   copy is current  return the copy, ask nobody
 *   copy is stale    return the copy NOW, refresh after the response
 *   no copy          ask RingLogix, save, return
 *   upstream failed  return whatever copy we have, however old
 *
 * The third line is the one that matters. A stale page is served at the speed
 * of our own database and is correct within half an hour; waiting for
 * RingLogix to answer so the page can be correct to the second costs seconds
 * on every single load, for data that changes a few times a day. The old copy
 * stays exactly as it was until the new one lands, so nothing flickers and
 * nothing half-updates.
 *
 * The last line is the one that was missing before: when RingLogix is slow,
 * rate-limiting, or behind a login challenge, these pages used to go blank.
 * Now they show this morning's answer with a date on it.
 */
// How long a saved copy is considered current. Deliberately NOT tied to the
// cron in vercel.json: this account is on Vercel's Hobby plan, which refuses
// any cron that runs more than once a day (the deploy fails outright, it
// doesn't silently downgrade). The cron is a warmer that fills the copy
// before the first visitor of the day; the freshness anyone actually sees
// comes from the stale-while-revalidate above, which refreshes behind
// whichever page load first finds the copy older than this.
const DEFAULT_TTL_MS = 30 * 60_000;

export type MirrorSource = "live" | "mirror" | "stale";

export interface Mirrored<T> {
  data: T;
  /** When the returned copy was taken. Null only when it came straight from upstream. */
  syncedAt: string | null;
  source: MirrorSource;
}

/**
 * `after()` throws outside a request (the cron calls these helpers directly),
 * and a background refresh is by definition optional. Never let either fact
 * take down the response that already has its data.
 */
function background(fn: () => Promise<unknown>): void {
  const run = () => {
    fn().catch((err) => console.error("[mirror] background refresh failed", err));
  };
  try {
    after(run);
  } catch {
    // Not inside a request scope — skip it rather than fire an unawaited
    // promise the platform may kill mid-write.
  }
}

async function refresh<T>(object: string, scope: string, fetcher: () => Promise<T>): Promise<T> {
  const data = await fetcher();
  await writeMirror(object, scope, data);
  return data;
}

export async function mirrored<T>(
  object: string,
  scope: string | undefined,
  fetcher: () => Promise<T>,
  opts: { fresh?: boolean; ttlMs?: number } = {},
): Promise<Mirrored<T>> {
  const sc = scope ?? "";
  const ttl = opts.ttlMs ?? DEFAULT_TTL_MS;
  const key = mirrorKey(object, sc);

  if (opts.fresh) {
    try {
      return { data: await refresh(object, sc, fetcher), syncedAt: null, source: "live" };
    } catch (err) {
      const saved = await readMirror<T>(key);
      if (!saved) throw err;
      return { data: saved.payload, syncedAt: saved.syncedAt, source: "stale" };
    }
  }

  const saved = await readMirror<T>(key);
  if (saved) {
    const age = Date.now() - new Date(saved.syncedAt).getTime();
    if (age < ttl) {
      return { data: saved.payload, syncedAt: saved.syncedAt, source: "mirror" };
    }
    background(() => refresh(object, sc, fetcher));
    return { data: saved.payload, syncedAt: saved.syncedAt, source: "stale" };
  }

  // Nothing saved yet, so there is nothing to fall back to: the first load of
  // an object we have never seen still waits for RingLogix, and still fails if
  // RingLogix does. Every load after it is served from our own database.
  return { data: await refresh(object, sc, fetcher), syncedAt: null, source: "live" };
}

/**
 * The same JSON body these routes have always returned, with the age of it in
 * the headers.
 *
 * Deliberately not in the body: every page reading these routes expects the
 * API's own shape, and wrapping it in `{ data, syncedAt }` would mean editing
 * all of them. A header is additive — nothing that ignores it notices, and a
 * page that wants to print "as of 07:04" can read it.
 */
export function mirroredJson<T>(r: Mirrored<T>): NextResponse {
  const headers: Record<string, string> = { "X-Data-Source": r.source };
  if (r.syncedAt) headers["X-Synced-At"] = r.syncedAt;
  return NextResponse.json(r.data, { headers });
}

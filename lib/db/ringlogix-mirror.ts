import { createServiceRoleClient } from "../supabase/server";

/**
 * Reads and writes of ringlogix_mirror — our own copy of what the RingLogix
 * API returns (supabase/migration-ringlogix-mirror.sql).
 *
 * Service role throughout, because the table grants nothing to anon or
 * authenticated. That is the point: the only way to this data is through an
 * API route that has already run denyUnlessEmployee().
 */
const TABLE = "ringlogix_mirror";

export interface MirrorRow<T = unknown> {
  payload: T;
  syncedAt: string;
  rowCount: number | null;
}

/**
 * Builds the primary key. The scope is the domain, and anything that changes
 * the answer — a page limit, a brand filter — belongs in it too, or two
 * different questions would overwrite each other's answer.
 */
export function mirrorKey(object: string, scope?: string): string {
  const s = (scope ?? "").trim();
  return s ? `${object}:${s}` : object;
}

export async function readMirror<T = unknown>(key: string): Promise<MirrorRow<T> | null> {
  const supabase = createServiceRoleClient();
  const { data, error } = await supabase
    .from(TABLE)
    .select("payload, synced_at, row_count")
    .eq("key", key)
    .maybeSingle();

  // A read failure is never fatal here: the caller can still go upstream.
  // Throwing would turn "our cache is unreachable" into "the page is broken",
  // which is strictly worse than the behaviour we had before the cache.
  if (error || !data) return null;

  return {
    payload: data.payload as T,
    syncedAt: data.synced_at as string,
    rowCount: (data.row_count as number | null) ?? null,
  };
}

/** Row count when the payload is a list — for the sanity check in the cron. */
function countOf(payload: unknown): number | null {
  if (Array.isArray(payload)) return payload.length;
  if (payload && typeof payload === "object") {
    for (const v of Object.values(payload as Record<string, unknown>)) {
      if (Array.isArray(v)) return v.length;
    }
  }
  return null;
}

/**
 * An empty answer does not get to erase a full one.
 *
 * Several of these objects answer "[]" rather than an error when the API user
 * is momentarily unhappy, or when RingLogix wants a domain and did not get
 * one - queues and devices both do it. Writing that over a good copy would
 * blank a page on a schedule, which is the one failure the mirror exists to
 * prevent.
 *
 * Time-bounded so it cannot pin a stale copy forever: if a customer really
 * has removed every device, the emptiness is accepted a day later.
 */
const EMPTY_OVERRIDE_AFTER_MS = 24 * 60 * 60_000;

async function wouldBlank(key: string, payload: unknown): Promise<boolean> {
  if (!Array.isArray(payload) || payload.length > 0) return false;
  const existing = await readMirror(key);
  if (!existing || !existing.rowCount) return false;
  const age = Date.now() - new Date(existing.syncedAt).getTime();
  return age < EMPTY_OVERRIDE_AFTER_MS;
}

export async function writeMirror(
  object: string,
  scope: string,
  payload: unknown,
): Promise<string> {
  const syncedAt = new Date().toISOString();
  const key = mirrorKey(object, scope);
  if (await wouldBlank(key, payload)) {
    console.warn(`[mirror] ${key}: upstream returned an empty list, keeping the saved copy`);
    return syncedAt;
  }
  const supabase = createServiceRoleClient();
  const { error } = await supabase.from(TABLE).upsert({
    key,
    object,
    scope: scope ?? "",
    payload: payload as never,
    row_count: countOf(payload),
    synced_at: syncedAt,
  });
  // Same reasoning as the read: failing to save a copy is not a reason to
  // fail the request that already has the live answer in hand.
  if (error) console.error(`[mirror] write ${object}:${scope} failed`, error.message);
  return syncedAt;
}

/** Every row we hold, newest first — what the status endpoint reports. */
export async function listMirrorState(): Promise<
  Array<{ key: string; object: string; scope: string; rowCount: number | null; syncedAt: string }>
> {
  const supabase = createServiceRoleClient();
  const { data, error } = await supabase
    .from(TABLE)
    .select("key, object, scope, row_count, synced_at")
    .order("synced_at", { ascending: false });
  if (error) return [];
  return (data ?? []).map((r) => ({
    key: r.key as string,
    object: r.object as string,
    scope: (r.scope as string) ?? "",
    rowCount: (r.row_count as number | null) ?? null,
    syncedAt: r.synced_at as string,
  }));
}

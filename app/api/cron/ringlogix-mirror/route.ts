import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, ApiAuthError } from "@/lib/api-auth";
import {
  getDeviceInventory,
  getDevices,
  getDIDs,
  getDialplans,
  getQueues,
  getSubscribers,
  getDeviceModels,
  isConfigured,
} from "@/lib/ringlogix";
import { runFresh } from "@/lib/ringlogix-fresh";
import { writeMirror } from "@/lib/db/ringlogix-mirror";
import { createServiceRoleClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Refreshes our copy of the RingLogix data, every half hour.
 *
 * The list pages no longer wait for RingLogix — they read
 * ringlogix_mirror and get an answer in milliseconds. This is the job that
 * keeps that answer close to true. Nothing is deleted and nothing is blanked
 * while it runs: each object is replaced only once its new payload has
 * arrived, so a failure upstream leaves the previous copy exactly as it was
 * and the pages carry on showing it.
 *
 * Two ways in, as with the mailbox job: Vercel's scheduler with CRON_SECRET,
 * or a signed-in administrator running it by hand.
 */

/** The fleet-wide objects — the ones the big list pages ask for. */
const FLEET: Array<{ object: string; run: () => Promise<unknown> }> = [
  { object: "dids", run: () => getDIDs() },
  { object: "subscribers", run: () => getSubscribers() },
  { object: "device-inventory", run: () => getDeviceInventory() },
  { object: "queues", run: () => getQueues() },
  { object: "dialplans", run: () => getDialplans() },
  { object: "device-models", run: () => getDeviceModels() },
  // conferences is deliberately absent: conference/read answers 403 for this
  // API user, so sweeping it would only write a failure to the log every half
  // hour. The route still saves a copy when a customer page asks for one.
];

/**
 * Per-domain copies get refreshed too, but only the ones somebody has
 * actually opened, oldest first, a few each run.
 *
 * Refreshing every object for all 207 customers would be well over a
 * thousand API calls every half hour for pages nobody is looking at. This
 * rotates instead: a customer page you visit is warm the next time you visit
 * it, and a customer nobody has opened costs nothing.
 */
const PER_RUN_DOMAIN_BUDGET = 12;

/** Leave room to finish and report rather than be killed mid-write. */
const STOP_STARTING_AFTER_MS = 240_000;

function hasCronSecret(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  return req.headers.get("authorization") === `Bearer ${secret}`;
}

const REFRESHERS: Record<string, (scope: string) => Promise<unknown>> = {
  dids: (d) => getDIDs(d || undefined),
  subscribers: (d) => getSubscribers(d || undefined),
  queues: (d) => getQueues(d || undefined),
  dialplans: (d) => getDialplans(d || undefined),
  devices: (d) => getDevices(d),
  "device-inventory": (d) => getDeviceInventory(d || undefined),
};

export async function GET(req: NextRequest) {
  if (!hasCronSecret(req)) {
    try {
      await requireAdmin();
    } catch (err) {
      if (err instanceof ApiAuthError) {
        return NextResponse.json({ error: err.message }, { status: err.status });
      }
      throw err;
    }
  }

  if (!isConfigured()) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }

  const started = Date.now();
  const refreshed: string[] = [];
  const failed: Array<{ key: string; reason: string }> = [];

  // runFresh(true) all the way down: this job exists to go and ask, so the
  // three-minute in-process memo in lib/server-cache.ts must not answer for it.
  for (const { object, run } of FLEET) {
    if (Date.now() - started > STOP_STARTING_AFTER_MS) break;
    try {
      const data = await runFresh(true, run);
      await writeMirror(object, "", data);
      refreshed.push(object);
    } catch (err) {
      failed.push({ key: object, reason: err instanceof Error ? err.message : String(err) });
    }
  }

  // Then the stalest per-domain copies, whatever they are.
  let domainsDone = 0;
  try {
    const supabase = createServiceRoleClient();
    const { data } = await supabase
      .from("ringlogix_mirror")
      .select("object, scope")
      .neq("scope", "")
      .order("synced_at", { ascending: true })
      .limit(PER_RUN_DOMAIN_BUDGET * 3);

    for (const row of (data ?? []) as Array<{ object: string; scope: string }>) {
      if (domainsDone >= PER_RUN_DOMAIN_BUDGET) break;
      if (Date.now() - started > STOP_STARTING_AFTER_MS) break;
      const fn = REFRESHERS[row.object];
      // A scope with a slash is a filtered question (a page limit, a brand);
      // those are cheap to re-ask on demand and not worth a slot here.
      if (!fn || row.scope.includes("/")) continue;
      try {
        const payload = await runFresh(true, () => fn(row.scope));
        await writeMirror(row.object, row.scope, payload);
        refreshed.push(`${row.object}:${row.scope}`);
        domainsDone++;
      } catch (err) {
        failed.push({
          key: `${row.object}:${row.scope}`,
          reason: err instanceof Error ? err.message : String(err),
        });
        domainsDone++;
      }
    }
  } catch (err) {
    failed.push({ key: "(per-domain scan)", reason: err instanceof Error ? err.message : String(err) });
  }

  return NextResponse.json({
    ok: failed.length === 0,
    refreshed,
    failed,
    elapsedMs: Date.now() - started,
  });
}

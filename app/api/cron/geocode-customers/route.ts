import { NextRequest, NextResponse } from "next/server";
import { ApiAuthError, requireAdmin } from "@/lib/api-auth";
import { geocodeCustomers } from "@/lib/geocode-customers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Put newly-addressed customers on the map.
 *
 * Two ways in, as with the other jobs here: Vercel's scheduler with
 * CRON_SECRET, or a signed-in administrator running it by hand from the map
 * page. Admin rather than employee because the hand-run path is a request to
 * somebody else's free geocoder -- a button anybody could hold down is a good
 * way to be blocked from it.
 *
 * Nearly always a no-op: it asks the geocoder only about customers whose
 * address is new or has changed since the last run.
 */
function hasCronSecret(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  return req.headers.get("authorization") === `Bearer ${secret}`;
}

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

  const limitParam = req.nextUrl.searchParams.get("limit");
  const limit = limitParam ? Number(limitParam) : undefined;

  try {
    const result = await geocodeCustomers({
      limit: Number.isFinite(limit) && limit! > 0 ? limit : undefined,
    });
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}

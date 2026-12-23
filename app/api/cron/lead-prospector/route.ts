import { NextRequest, NextResponse } from "next/server";
import { ApiAuthError, requireAdmin } from "@/lib/api-auth";
import { runProspector } from "@/lib/leads/prospector";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * The daily lead sweep.
 *
 * Two ways in, as with the other jobs here: Vercel's scheduler with
 * CRON_SECRET, or a signed-in administrator running it by hand. The hand-run
 * path is admin-only rather than employee-only because this one spends real
 * money every time it is called - a page that anybody could refresh into a
 * scraper run would empty the month's credit in an afternoon.
 *
 * `?dry=1` does everything except write the leads, which still costs Apify
 * credit: the scraping is the expensive half and there is no way to see what
 * a query returns without paying for it.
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

  const dryRun = req.nextUrl.searchParams.get("dry") === "1";

  try {
    const result = await runProspector({ dryRun });
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}

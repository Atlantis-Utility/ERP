import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, ApiAuthError } from "@/lib/api-auth";
import { runCalendarAlerts } from "@/lib/calendar-alerts/run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// A calendar read and one Haiku call per person, then one text each. Small,
// but Graph and the PBX are both network hops and both can be slow.
export const maxDuration = 120;

/**
 * The morning calendar text.
 *
 * Two ways in, the same pair the mailbox pass uses:
 *
 *   Vercel's scheduler, with CRON_SECRET as a bearer token.
 *   A signed-in administrator, for running it by hand - which is also the
 *   only way to reach ?dry=1, and ?dry=1 is how you watch it decide
 *   without anybody's phone going off.
 *
 * Who it texts is decided one person at a time on the Employees page, and
 * never by a default: the switch is absent on every record until somebody
 * turns it on, and a missing field is read as off.
 */
function hasCronSecret(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  return req.headers.get("authorization") === `Bearer ${secret}`;
}

export async function GET(req: NextRequest) {
  const scheduled = hasCronSecret(req);
  let dryRun = false;

  try {
    if (!scheduled) {
      // Not the scheduler. Either an administrator, or nobody.
      await requireAdmin();
      dryRun = req.nextUrl.searchParams.get("dry") === "1";
    }

    if (!process.env.CRON_SECRET) {
      return NextResponse.json(
        { error: "CRON_SECRET isn't set, so a scheduled run could not be told apart from anyone else's." },
        { status: 503 },
      );
    }

    const result = await runCalendarAlerts({ dryRun });
    console.log(
      `[calendar-alerts] ${dryRun ? "dry run: " : ""}${result.checked} checked, ` +
        `${result.texted} texted, $${result.costUsd.toFixed(4)}`,
    );
    return NextResponse.json({ ok: true, dryRun, ...result });
  } catch (err) {
    if (err instanceof ApiAuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("[calendar-alerts] failed", err);
    return NextResponse.json({ error: String(err).slice(0, 300) }, { status: 500 });
  }
}

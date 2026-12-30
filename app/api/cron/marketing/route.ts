import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/api-auth";
import { draftOutreach } from "@/lib/marketing/outreach";
import { runDaily } from "@/lib/marketing/posts";
import { marketingFailure } from "@/lib/marketing/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Once a day: hand approved posts to Buffer, check on the ones that were
 * due, draft the week ahead and a few lead emails. It never approves a post
 * and never sends an email. Runs an hour after the lead sweep.
 */
function hasCronSecret(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  return Boolean(secret) && req.headers.get("authorization") === `Bearer ${secret}`;
}

export async function GET(req: NextRequest) {
  try {
    if (!hasCronSecret(req)) await requireAdmin();
    const posts = await runDaily();
    const outreach = posts.started
      ? await draftOutreach().catch((e: Error) => ({ drafted: 0, notes: [e.message] }))
      : null;
    console.log("[marketing]", JSON.stringify({ posts, outreach }));
    return NextResponse.json({ ok: true, posts, outreach });
  } catch (err) {
    return marketingFailure(err, "cron");
  }
}

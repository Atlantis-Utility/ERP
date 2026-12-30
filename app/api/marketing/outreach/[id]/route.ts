import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/api-auth";
import { actOnOutreach, type OutreachAction } from "@/lib/marketing/outreach";
import { MarketingError } from "@/lib/marketing/errors";
import { marketingFailure } from "@/lib/marketing/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NOTES: Record<OutreachAction, string> = {
  save: "Saved", sent: "Marked as sent", replied: "Follow-ups stopped",
  opted_out: "They won't be emailed again", discard: "Discarded",
};

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await requireAdmin();
    const { id } = await params;
    const body = (await req.json().catch(() => ({}))) as { action?: OutreachAction; subject?: string; body?: string };
    if (!body.action || !(body.action in NOTES)) throw new MarketingError("Unknown action");
    await actOnOutreach(id, body.action, actor.email, body);
    return NextResponse.json({ note: NOTES[body.action] });
  } catch (err) {
    return marketingFailure(err, "outreach");
  }
}

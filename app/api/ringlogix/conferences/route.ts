import { NextRequest, NextResponse } from "next/server";
import { getConferences, isConfigured } from "@/lib/ringlogix";
import { ringlogixFailure } from "@/lib/ringlogix-response";
import { denyUnlessEmployee } from "@/lib/ringlogix-guard";
import { runFresh, wantsFresh } from "@/lib/ringlogix-fresh";
import { mirrored, mirroredJson } from "@/lib/ringlogix-mirrored";

export async function GET(req: NextRequest) {
  const denied = await denyUnlessEmployee();
  if (denied) return denied;

  if (!isConfigured()) return NextResponse.json({ error: "not_configured" }, { status: 503 });
  const domain = req.nextUrl.searchParams.get("domain") ?? undefined;
  try {
    const r = await mirrored("conferences", domain, () => runFresh(true, () => getConferences(domain)), {
      fresh: wantsFresh(req),
    });
    return mirroredJson(r);
  } catch (err) {
    return ringlogixFailure(err);
  }
}

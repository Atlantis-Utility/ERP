import { NextRequest, NextResponse } from "next/server";
import { getDeviceInventory, isConfigured } from "@/lib/ringlogix";
import { ringlogixFailure } from "@/lib/ringlogix-response";
import { denyUnlessEmployee } from "@/lib/ringlogix-guard";
import { runFresh, wantsFresh } from "@/lib/ringlogix-fresh";

export async function GET(req: NextRequest) {
  const denied = await denyUnlessEmployee();
  if (denied) return denied;

  if (!isConfigured()) return NextResponse.json({ error: "not_configured" }, { status: 503 });
  const domain = req.nextUrl.searchParams.get("domain") ?? undefined;
  try {
    const data = await runFresh(wantsFresh(req), () => getDeviceInventory(domain, req.nextUrl.searchParams.get("limit") ?? undefined));
    return NextResponse.json(data);
  } catch (err) {
    return ringlogixFailure(err);
  }
}

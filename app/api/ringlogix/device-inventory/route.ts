import { NextRequest, NextResponse } from "next/server";
import { getDeviceInventory, isConfigured } from "@/lib/ringlogix";
import { ringlogixFailure } from "@/lib/ringlogix-response";
import { denyUnlessEmployee } from "@/lib/ringlogix-guard";
import { runFresh, wantsFresh } from "@/lib/ringlogix-fresh";
import { mirrored, mirroredJson } from "@/lib/ringlogix-mirrored";

export async function GET(req: NextRequest) {
  const denied = await denyUnlessEmployee();
  if (denied) return denied;

  if (!isConfigured()) return NextResponse.json({ error: "not_configured" }, { status: 503 });
  const domain = req.nextUrl.searchParams.get("domain") ?? undefined;
  const limit = req.nextUrl.searchParams.get("limit") ?? undefined;
  try {
    // The limit goes in the scope: "every device" and "the first 100" are
    // different answers, and one must not overwrite the other.
    const scope = [domain ?? "", limit ? `n${limit}` : ""].filter(Boolean).join("/");
    const r = await mirrored("device-inventory", scope, () => runFresh(true, () => getDeviceInventory(domain, limit)), {
      fresh: wantsFresh(req),
    });
    return mirroredJson(r);
  } catch (err) {
    return ringlogixFailure(err);
  }
}

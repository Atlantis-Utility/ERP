import { NextRequest, NextResponse } from "next/server";
import { getDeviceModels, isConfigured } from "@/lib/ringlogix";
import { ringlogixFailure } from "@/lib/ringlogix-response";
import { denyUnlessEmployee } from "@/lib/ringlogix-guard";
import { runFresh, wantsFresh } from "@/lib/ringlogix-fresh";
import { mirrored, mirroredJson } from "@/lib/ringlogix-mirrored";

export async function GET(req: NextRequest) {
  const denied = await denyUnlessEmployee();
  if (denied) return denied;

  if (!isConfigured()) return NextResponse.json({ error: "not_configured" }, { status: 503 });
  const p = req.nextUrl.searchParams;
  try {
    const brand = p.get("brand") ?? undefined;
    const model = p.get("model") ?? undefined;
    const scope = [brand ?? "", model ?? ""].filter(Boolean).join("/");
    const r = await mirrored("device-models", scope, () => runFresh(true, () => getDeviceModels({ brand, model })), {
      fresh: wantsFresh(req),
    });
    return mirroredJson(r);
  } catch (err) {
    return ringlogixFailure(err);
  }
}

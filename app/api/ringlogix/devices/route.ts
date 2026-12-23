import { NextRequest, NextResponse } from "next/server";
import { getDevices, getDeviceInventory, isConfigured } from "@/lib/ringlogix";
import { ringlogixFailure } from "@/lib/ringlogix-response";
import { denyUnlessEmployee } from "@/lib/ringlogix-guard";
import { runFresh, wantsFresh } from "@/lib/ringlogix-fresh";
import { mirrored, mirroredJson } from "@/lib/ringlogix-mirrored";

/** `sip:109@285142` -> `109`. Empty for the `sip:@domain` placeholder rows. */
function extensionOf(uri: unknown): string {
  const m = String(uri ?? "").match(/^sip:([^@]+)@/);
  return m ? m[1] : "";
}

/**
 * Devices, reseller-wide or for one domain.
 *
 * `device/read` requires a domain - without one RingLogix answers "400
 * Missing request parameters", which this route turned into a 500. The
 * Devices page asks for every domain at once, so it had been failing on
 * every load since whenever that started; it looked fine only because the
 * page paints a localStorage copy first and swallows a silent refresh
 * failure. A page showing a cached list it can no longer refresh is the
 * same class of bug as the customer list that was a week old.
 *
 * The `mac` object (device inventory) does answer reseller-wide - 162 KB
 * across every domain - and carries the same facts under different names,
 * so that is what a domain-less request is served, mapped into the shape
 * the page already renders.
 */
export async function GET(req: NextRequest) {
  const denied = await denyUnlessEmployee();
  if (denied) return denied;

  if (!isConfigured()) return NextResponse.json({ error: "not_configured" }, { status: 503 });
  const domain = req.nextUrl.searchParams.get("domain") ?? undefined;
  const fresh = wantsFresh(req);

  try {
    if (domain) {
      const r = await mirrored("devices", domain, () => runFresh(true, () => getDevices(domain)), { fresh });
      return mirroredJson(r);
    }

    // Deliberately the same key the /device-inventory route writes: it is the
    // same call with the same arguments, so one saved copy answers both and
    // the fleet-wide inventory is fetched once per half hour, not twice.
    const inv = await mirrored<Array<Record<string, unknown>> | null>(
      "device-inventory",
      "",
      () => runFresh(true, () => getDeviceInventory()) as Promise<Array<Record<string, unknown>> | null>,
      { fresh },
    );
    const inventory = inv.data;

    const rows = (inventory ?? []).map((d) => ({
      // The MAC is the device's identity in the inventory; `device` is what
      // the page's column is called.
      device: String(d.mac ?? "").toUpperCase(),
      domain: String(d.domain ?? ""),
      // A device can carry several registrations; the first real one is the
      // extension a person would recognise it by.
      subscriber:
        extensionOf(d.device1) || extensionOf(d.device2) || extensionOf(d.device3) || "",
      description: String(d.notes ?? ""),
      model: String(d.model ?? ""),
      type: "",
      status: "",
      config: String(d.server ?? ""),
      territory: String(d.territory ?? ""),
    }));

    // The rows are mapped on the way out rather than saved mapped, so a change
    // to the shape above takes effect on the next page load instead of waiting
    // for the copy to be refreshed.
    return mirroredJson({ ...inv, data: rows });
  } catch (err) {
    return ringlogixFailure(err);
  }
}

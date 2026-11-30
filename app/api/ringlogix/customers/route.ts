import { NextResponse, type NextRequest } from "next/server";
import type { PortalCustomer } from "@/lib/ringlogix-portal";
import { isPortalConfigured } from "@/lib/ringlogix-portal";
import { createClient } from "@/lib/supabase/server";
import { ringlogixFailure } from "@/lib/ringlogix-response";
import { callerHasPageOption } from "@/lib/page-options-server";
import { CUSTOMER_BILLING } from "@/lib/page-options";
import { denyUnlessEmployee } from "@/lib/ringlogix-guard";
import { wantsFresh } from "@/lib/ringlogix-fresh";
import { currentPortalCustomers } from "@/lib/ringlogix-customer-source";

export const dynamic = "force-dynamic";

// The balance and the credit limit are a separate grant from the page
// (lib/page-options.ts), and withholding a column in the browser leaves
// the number in the response for anyone who opens the network tab. So
// whoever isn't allowed to see it is served a record without it.
function withoutBilling(customers: PortalCustomer[]): PortalCustomer[] {
  return customers.map((c) => ({ ...c, balance: "", creditLimit: "" }));
}

export async function GET(req: NextRequest) {
  // This one was missed when the rest of the RingLogix API was closed: with
  // no check at all it served all 207 customers - company, contact name,
  // email and phone - to anyone who could reach the app, signed in or not.
  const denied = await denyUnlessEmployee();
  if (denied) return denied;

  const billing = await callerHasPageOption(CUSTOMER_BILLING);

  let supabase = null;
  try {
    supabase = await createClient();
  } catch {
    // No mirror available; the portal is then the only source.
  }

  try {
    // Freshness policy lives in lib/ringlogix-customer-source.ts, shared with
    // the billing route so the two cannot drift into disagreeing about how
    // old a balance is allowed to be.
    const got = await currentPortalCustomers(supabase, wantsFresh(req));

    if (got.customers.length === 0 && !isPortalConfigured()) {
      return NextResponse.json({ error: "not_configured" }, { status: 503 });
    }

    // Said in the response, not just the logs: a page that is showing an old
    // list because the portal is refusing should be able to say so rather
    // than present it as current.
    const res = NextResponse.json(billing ? got.customers : withoutBilling(got.customers));
    res.headers.set("X-Customer-Source", got.source);
    if (got.syncedAt) res.headers.set("X-Customer-Synced-At", got.syncedAt);
    return res;
  } catch (err) {
    return ringlogixFailure(err);
  }
}

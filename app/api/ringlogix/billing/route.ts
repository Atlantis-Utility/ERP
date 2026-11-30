import { NextResponse, type NextRequest } from "next/server";
import { BILLING_UNAVAILABLE } from "@/lib/ringlogix";
import { isPortalConfigured } from "@/lib/ringlogix-portal";
import { createClient } from "@/lib/supabase/server";
import { ringlogixFailure } from "@/lib/ringlogix-response";
import { denyUnlessEmployee } from "@/lib/ringlogix-guard";
import { callerHasPageOption } from "@/lib/page-options-server";
import { CUSTOMER_BILLING } from "@/lib/page-options";
import { wantsFresh } from "@/lib/ringlogix-fresh";
import { currentPortalCustomers } from "@/lib/ringlogix-customer-source";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * What we can actually tell you about money.
 *
 * Not the API. This used to call `reseller_client/read`, which is answered
 * "Bad request. Unknown object." - the object does not exist, and never
 * did; RingLogix put billing in their RingOS API and list that as
 * unavailable. There are no invoices, no line items and no commissions to
 * be had over the wire.
 *
 * What does exist is the balance and credit limit on the reseller portal's
 * own customer list. Those come through the same freshness policy the
 * customers route uses (lib/ringlogix-customer-source.ts) - deliberately
 * shared, because this page and that one were reading the same Supabase
 * mirror with no staleness check and would both have gone on quietly
 * serving week-old balances.
 */
export async function GET(req: NextRequest) {
  const denied = await denyUnlessEmployee();
  if (denied) return denied;

  // The balance is a separate grant from the page itself; without it there
  // is nothing on this route worth serving.
  const allowed = await callerHasPageOption(CUSTOMER_BILLING);
  if (!allowed) {
    return NextResponse.json(
      { error: "Balances are a separate permission; ask an administrator for the billing option." },
      { status: 403 },
    );
  }

  let supabase = null;
  try {
    supabase = await createClient();
  } catch {
    // No mirror available; the portal is then the only source.
  }

  try {
    const got = await currentPortalCustomers(supabase, wantsFresh(req));

    if (got.customers.length === 0 && !isPortalConfigured()) {
      return NextResponse.json({ error: "not_configured" }, { status: 503 });
    }

    const money = (v: string) => Number(String(v ?? "").replace(/[^0-9.-]/g, "")) || 0;

    return NextResponse.json({
      source: got.source,
      // So the page can say "as of 14:05" rather than implying this second.
      syncedAt: got.syncedAt,
      apiBilling: { available: false, reason: BILLING_UNAVAILABLE },
      clients: got.customers.map((c) => ({
        id: c.id,
        company: c.company,
        contact: c.contact,
        status: c.status,
        balance: money(c.balance),
        creditLimit: money(c.creditLimit),
      })),
    });
  } catch (err) {
    return ringlogixFailure(err);
  }
}

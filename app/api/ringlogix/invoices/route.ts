import { NextResponse, type NextRequest } from "next/server";
import { getInvoices, arrearsByCustomer, ageReceivables } from "@/lib/ringlogix-invoices";
import { isPortalConfigured } from "@/lib/ringlogix-portal";
import { ringlogixFailure } from "@/lib/ringlogix-response";
import { denyUnlessEmployee } from "@/lib/ringlogix-guard";
import { callerHasPageOption } from "@/lib/page-options-server";
import { CUSTOMER_BILLING } from "@/lib/page-options";
import { runFresh, wantsFresh } from "@/lib/ringlogix-fresh";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Invoices, reseller-wide or for one customer.
 *
 * Behind the same permission as balances: an invoice says more about a
 * customer's money than the balance does, so it cannot be a weaker grant
 * than the number it explains.
 *
 * `?customer=281101` narrows to one domain. The portal's own endpoint
 * ignores a customer id and answers reseller-wide no matter what, so the
 * filtering happens here - which also means the one cached pull serves
 * every customer page rather than one portal round trip each.
 */
export async function GET(req: NextRequest) {
  const denied = await denyUnlessEmployee();
  if (denied) return denied;

  const allowed = await callerHasPageOption(CUSTOMER_BILLING);
  if (!allowed) {
    return NextResponse.json(
      { error: "Invoices are a separate permission; ask an administrator for the billing option." },
      { status: 403 },
    );
  }

  if (!isPortalConfigured()) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }

  const customer = req.nextUrl.searchParams.get("customer");
  const from = req.nextUrl.searchParams.get("from") ?? undefined;
  const to = req.nextUrl.searchParams.get("to") ?? undefined;
  const fresh = wantsFresh(req);

  try {
    const all = await runFresh(fresh, () => getInvoices({ from, to }));
    const invoices = customer ? all.filter((i) => i.customerId === String(customer)) : all;

    return NextResponse.json({
      invoices,
      // Worked out here rather than in the browser so the customer page and
      // the billing page cannot drift into two different answers.
      arrears: arrearsByCustomer(invoices),
      buckets: ageReceivables(invoices),
      billed: invoices.reduce((s, i) => s + i.net, 0),
      outstanding: invoices.reduce((s, i) => s + i.open, 0),
    });
  } catch (err) {
    return ringlogixFailure(err);
  }
}

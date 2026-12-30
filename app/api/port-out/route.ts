import { NextResponse } from "next/server";

import { ApiAuthError, requireAdmin } from "@/lib/api-auth";
import { createServiceRoleClient } from "@/lib/supabase/server";
import { isMissingTable, listRequests, toCard } from "@/lib/db/port-out";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Every port-out and cancellation request, for the Review page.
 *
 * Administrators only. Not because the rest of the company cannot be trusted,
 * but because approving one of these sends a document to a customer over the
 * company's name, and one of them carries the PIN that moves their numbers.
 *
 * The rows go out redacted (see toCard): the PIN becomes "we have one" and
 * the numbers become a count. A reviewer deciding whether to send the record
 * does not need to read the credential, and a value that never reaches the
 * browser cannot leak from it.
 */
export async function GET() {
  try {
    await requireAdmin();
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }

  try {
    const rows = await listRequests(createServiceRoleClient());
    return NextResponse.json({ requests: rows.map(toCard) });
  } catch (err) {
    const message = err instanceof Error ? err.message : "unknown error";
    // A missing table is a migration that has not been pasted yet, not a
    // fault: the page should say so rather than show a red error.
    if (isMissingTable(message)) return NextResponse.json({ requests: [], migrated: false });
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

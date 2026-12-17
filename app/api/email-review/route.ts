import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { requireEmployee, ApiAuthError } from "@/lib/api-auth";
import { reviewFromRow } from "@/lib/db/email-intel";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The review queue for the signed-in person's own mailbox.
 *
 * Read through the session client, not the service role, so the row-level
 * policy decides what comes back. That is the point: the policy scopes rows
 * to the mailbox owner, and reading with the service key here would quietly
 * hand one employee another's correspondence the day a second mailbox is
 * switched on.
 */
export async function GET(req: NextRequest) {
  let actor;
  try {
    actor = await requireEmployee();
  } catch (err) {
    if (err instanceof ApiAuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }

  const status = new URL(req.url).searchParams.get("status") ?? "pending";
  if (!["pending", "approved", "rejected", "all"].includes(status)) {
    return NextResponse.json({ error: "bad status" }, { status: 400 });
  }

  const supabase = await createClient();
  let query = supabase
    .from("email_review_items")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(200);
  if (status !== "all") query = query.eq("status", status);

  const { data, error } = await query;
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({
    mailbox: actor.email,
    items: (data ?? []).map(reviewFromRow),
  });
}

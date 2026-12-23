import { NextRequest, NextResponse } from "next/server";
import { createServiceRoleClient } from "@/lib/supabase/server";
import { requireEmployee, ApiAuthError } from "@/lib/api-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The replies the agent has drafted in the signed-in person's own mailbox.
 *
 * Read with the service role, because `email_support_drafts` has row-level
 * security on with no policy - nothing but the service key can see it. That
 * makes the `.eq("mailbox", actor.email)` below the only thing standing
 * between one employee and another's correspondence, so it is derived from
 * the session and never from the request. A mailbox parameter is not
 * accepted here at all, deliberately: there is no way to ask for someone
 * else's drafts, even as an administrator.
 *
 * That is one notch weaker than /api/email-review next door, where the
 * policy itself does the scoping. The difference is worth knowing about: if
 * this route is ever copied, the filter has to be copied with it.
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

  const status = new URL(req.url).searchParams.get("status") ?? "waiting";
  const sb = createServiceRoleClient();

  let query = sb
    .from("email_support_drafts")
    .select("*")
    .eq("mailbox", actor.email.toLowerCase())
    .order("created_at", { ascending: false })
    .limit(100);

  // "waiting" is the working view: a reply sitting in Drafts that nobody has
  // dealt with yet. The rest are history, and skipped rows are the agent's
  // own record of what it chose not to answer - useful for judging it, not
  // for working through.
  if (status === "waiting") query = query.in("status", ["drafted", "holding"]);
  else if (status !== "all") query = query.eq("status", status);

  const { data, error } = await query;
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  return NextResponse.json({ drafts: data ?? [] });
}

import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requireAdmin, ApiAuthError } from "@/lib/api-auth";
import { syncSubscriptions, heldSubscriptions, type Kind } from "@/lib/graph-subscriptions/subscribe";
import { sharedMailboxes } from "@/lib/port-out/mailboxes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Three calls to Graph per person, each a network round trip.
export const maxDuration = 120;

/**
 * Keeping the standing orders standing.
 *
 * A Graph subscription lasts under seven days and then stops, with no error
 * anywhere - the app simply goes quiet, and quiet is exactly what a working
 * webhook also looks like. So this runs every morning, pushes the expiry on
 * everything we hold, creates what is missing, and drops what belongs to
 * somebody who has since been switched off. Renewing daily against a six-day
 * expiry means this job can fail five mornings running before anything is
 * actually lost.
 *
 * Who gets watched follows the switches on the employee record and nothing
 * else: the mailbox pair for whoever has the nightly mail read turned on,
 * the calendar for whoever has the text turned on. Turn a switch off and the
 * next run of this takes the subscription away at Microsoft's end, so we
 * stop being sent a person's mail the same day we stop being allowed to
 * read it.
 */
function hasCronSecret(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  return req.headers.get("authorization") === `Bearer ${secret}`;
}

const MAIL_KINDS: Kind[] = ["inbox", "sentitems"];

async function wanted(): Promise<{ mailbox: string; kinds: Kind[] }[]> {
  const db = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } },
  );
  const { data, error } = await db.from("employees").select("email, status, data");
  if (error) throw error;

  const out = new Map<string, Set<Kind>>();
  for (const row of (data ?? []) as Record<string, unknown>[]) {
    const extra = (row.data ?? {}) as Record<string, unknown>;
    const email = String(row.email ?? "").trim().toLowerCase();
    if (!email.endsWith("@atlantisutility.com")) continue;

    const status = String(row.status ?? "").trim().toLowerCase();
    if (status === "inactive" || status === "terminated" || status === "offboarded") continue;

    const kinds = out.get(email) ?? new Set<Kind>();
    if (extra.emailIntel === true) for (const k of MAIL_KINDS) kinds.add(k);
    if (extra.smsAlerts === true) kinds.add("events");
    if (kinds.size) out.set(email, kinds);
  }

  // The shared support addresses, which have no employee record and so can
  // never appear above. Inbox only: nothing is drafted or sent from them, and
  // the one thing we need to hear about is a customer writing in.
  for (const box of sharedMailboxes()) {
    const kinds = out.get(box) ?? new Set<Kind>();
    kinds.add("inbox");
    out.set(box, kinds);
  }

  return [...out.entries()]
    .map(([mailbox, kinds]) => ({ mailbox, kinds: [...kinds] }))
    .sort((a, b) => a.mailbox.localeCompare(b.mailbox));
}

export async function GET(req: NextRequest) {
  try {
    if (!hasCronSecret(req)) await requireAdmin();

    const list = await wanted();
    const result = await syncSubscriptions(list);
    const held = await heldSubscriptions();

    console.log(
      `[graph-subscriptions] ${result.created} created, ${result.renewed} renewed, ` +
        `${result.removed} removed; ${held.length} live`,
    );
    return NextResponse.json({
      ok: true,
      ...result,
      live: held.map((h) => ({ mailbox: h.mailbox, kind: h.kind, expires: h.expires })),
    });
  } catch (err) {
    if (err instanceof ApiAuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("[graph-subscriptions] failed", err);
    return NextResponse.json({ error: String(err).slice(0, 300) }, { status: 500 });
  }
}

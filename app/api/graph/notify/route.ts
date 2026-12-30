import { NextRequest, NextResponse } from "next/server";
import { after } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { heldSubscriptions, clientStateFor, type Kind } from "@/lib/graph-subscriptions/subscribe";
import { runSupport } from "@/lib/email-intel/support";
import { runCalendarAlerts } from "@/lib/calendar-alerts/run";
import { runDetect } from "@/lib/port-out/detect";
import { runLnpSweep } from "@/lib/port-out/lnp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// The work happens in after(), and after() runs under the route's own budget.
export const maxDuration = 300;

/**
 * Microsoft knocking.
 *
 * This is the one route in the app that answers without a login, because the
 * caller is Microsoft and Microsoft has no account here. What stands in for
 * the login is `clientState`: a secret handed over when each subscription was
 * made, returned on every notification, and compared here. Graph does not
 * sign its posts, so this string is the whole of the door - which is why it
 * is checked per notification rather than per request, and why the secret is
 * different for the calendar than for the mailbox. A notification that fails
 * the check is dropped and the rest of the batch is still handled.
 *
 * Two shapes arrive here.
 *
 *   The handshake. Graph will not create a subscription until this URL has
 *   proved it exists, by echoing a token back as plain text within seconds.
 *   JSON fails it - and fails it silently, as a subscription that never got
 *   made - so the token goes back with an explicit text/plain content type
 *   and nothing else in the body.
 *
 *   The notification itself. Answered 202 straight away and worked on
 *   afterwards, because Graph gives a few seconds before it calls this a
 *   failure and starts retrying - and a mailbox pass takes longer than that.
 *
 * The body says which subscription fired, not whose mailbox it was: Graph
 * writes the resource path with the user's object id, not the address we
 * subscribed with. So the mailbox is looked up from the subscription id we
 * stored when we made it, and a notification for a subscription we do not
 * recognise is ignored rather than guessed at.
 */

/** Don't run the same pass twice in a flurry. Per mailbox, per kind. */
const DEBOUNCE_SECONDS: Record<Kind, number> = {
  inbox: 90,
  sentitems: 90,
  events: 300,
};

const DEBOUNCE_KEY = "graph-notify:last";

function db() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } },
  );
}

interface Notification {
  subscriptionId?: string;
  clientState?: string;
  changeType?: string;
}

export async function POST(req: NextRequest) {
  // ── The handshake ──
  // Answered before anything else is read: Graph sends no body worth parsing
  // here, and any work done first is time spent against a short deadline.
  const validationToken = req.nextUrl.searchParams.get("validationToken");
  if (validationToken) {
    return new NextResponse(validationToken, {
      status: 200,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  const body = (await req.json().catch(() => ({}))) as { value?: Notification[] };
  const notifications = Array.isArray(body.value) ? body.value : [];
  if (notifications.length === 0) return new NextResponse(null, { status: 202 });

  let known: Awaited<ReturnType<typeof heldSubscriptions>>;
  try {
    known = await heldSubscriptions();
  } catch {
    // Can't tell ours from anyone else's, so treat none of it as ours. A 202
    // rather than a 500: Graph retries a failure, and retrying will not make
    // the database reachable.
    return new NextResponse(null, { status: 202 });
  }
  const byId = new Map(known.map((h) => [h.id, h]));

  // Several notifications usually mean several messages in one mailbox, and
  // the pass reads the mailbox rather than the message - so one run covers
  // all of them.
  const work = new Map<string, { mailbox: string; kind: Kind }>();
  let rejected = 0;

  for (const n of notifications) {
    const held = n.subscriptionId ? byId.get(n.subscriptionId) : undefined;
    if (!held) continue;
    if (n.clientState !== clientStateFor(held.kind)) {
      rejected += 1;
      continue;
    }
    work.set(`${held.mailbox}:${held.kind}`, { mailbox: held.mailbox, kind: held.kind });
  }

  if (rejected > 0) {
    console.warn(`[graph-notify] dropped ${rejected} notification(s) with the wrong clientState`);
  }
  if (work.size === 0) return new NextResponse(null, { status: 202 });

  after(async () => {
    for (const [key, { mailbox, kind }] of work) {
      try {
        if (await recentlyRan(key, DEBOUNCE_SECONDS[kind])) {
          console.log(`[graph-notify] ${key}: skipped, ran moments ago`);
          continue;
        }
        await markRan(key);

        if (kind === "events") {
          const r = await runCalendarAlerts({ only: [mailbox] });
          console.log(`[graph-notify] ${key}: ${r.texted} texted. ${r.notes.join(" | ")}`);
        } else {
          // Two hours, not the nightly day and a half: this fires because
          // something just arrived, and anything older has already been
          // through a pass. Drafts are keyed on the conversation, so a
          // second look at a thread cannot produce a second draft.
          const r = await runSupport(mailbox, { lookbackHours: 2 });
          console.log(
            `[graph-notify] ${key}: considered ${r.considered}, drafted ${r.drafted}, ` +
              `holding ${r.holding}, skipped ${r.skipped}`,
          );

          // The two things that are expensive to miss: a customer asking to
          // leave, and the carrier answering with the PIN. Both are keyed on
          // the thread, so looking twice cannot raise a second request or
          // store a second PIN.
          const found = await runDetect(mailbox, { lookbackHours: 2 });
          const carrier = await runLnpSweep(mailbox, { lookbackHours: 48 });
          if (found.raised || carrier.matched || found.notes.length || carrier.notes.length) {
            console.log(
              `[graph-notify] ${key}: port-out raised ${found.raised}, PINs ${carrier.matched}` +
                [...found.notes, ...carrier.notes].map((n) => ` | ${n}`).join(""),
            );
          }
        }
      } catch (err) {
        console.error(`[graph-notify] ${key} failed`, err);
      }
    }
  });

  return new NextResponse(null, { status: 202 });
}

async function recentlyRan(key: string, seconds: number): Promise<boolean> {
  const { data } = await db().from("settings").select("value").eq("key", DEBOUNCE_KEY).maybeSingle();
  const at = ((data?.value ?? {}) as Record<string, string>)[key];
  return Boolean(at) && Date.now() - Date.parse(at) < seconds * 1000;
}

async function markRan(key: string): Promise<void> {
  const client = db();
  const { data } = await client.from("settings").select("value").eq("key", DEBOUNCE_KEY).maybeSingle();
  const value = { ...((data?.value ?? {}) as Record<string, string>), [key]: new Date().toISOString() };
  await client.from("settings").upsert({ key: DEBOUNCE_KEY, value });
}

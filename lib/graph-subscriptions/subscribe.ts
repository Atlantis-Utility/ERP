/**
 * Standing orders to Microsoft: tell us the moment something happens.
 *
 * Everything in this app used to run on a clock, and a clock is the wrong
 * instrument for most of it. A customer writes at 10am and the support agent
 * looks at 5am the next morning; by then the question is nineteen hours old
 * and somebody has answered it by hand. A subscription turns that round:
 * Graph posts to us within seconds of the message landing, and the pass runs
 * against a mailbox that has just changed rather than one that might have.
 *
 * Three per person, because three different things are worth knowing about:
 *
 *   inbox       a customer wrote. The support agent should look now.
 *   sentitems   somebody answered. What we drafted may be moot.
 *   events      a meeting was booked or moved.
 *
 * Subscriptions are not permanent. Outlook caps them at 10,080 minutes -
 * under seven days - so one has to be renewed or it simply stops, silently,
 * and the only symptom is that the app goes quiet. They are therefore asked
 * for six days and renewed every morning: five days of slack, so the feature
 * survives the renewal job failing for most of a week.
 *
 * Graph does not sign its notifications. The only thing separating a real one
 * from anybody on the internet who knows our URL is `clientState`: a secret
 * we hand over when the subscription is made and that comes back on every
 * notification. Without GRAPH_WEBHOOK_SECRET set, nothing here subscribes at
 * all - an unauthenticated webhook that triggers mailbox reads is worse than
 * no webhook.
 */

import { createClient } from "@supabase/supabase-js";
import { getGraphToken } from "@/lib/microsoft/graph";

/** Six days. The cap is seven; the day of margin is the renewal job's slack. */
const LIFETIME_MINUTES = 8640;

/** Where the subscription ids we own are remembered. */
const STATE_KEY = "graph-subscriptions";

export type Kind = "inbox" | "sentitems" | "events";

const RESOURCE: Record<Kind, (mailbox: string) => string> = {
  inbox: (m) => `users/${m}/mailFolders('inbox')/messages`,
  sentitems: (m) => `users/${m}/mailFolders('sentitems')/messages`,
  events: (m) => `users/${m}/events`,
};

/**
 * `updated` on a mail folder fires for every read receipt, flag and category
 * change - a torrent that says nothing. A message arriving is the only mail
 * event worth waking for. A calendar entry is the opposite: the move is
 * usually the news.
 */
const CHANGE_TYPE: Record<Kind, string> = {
  inbox: "created",
  sentitems: "created",
  events: "created,updated",
};

export function isSubscribingConfigured(): boolean {
  return Boolean(process.env.GRAPH_WEBHOOK_SECRET?.trim() && notifyUrl());
}

export function notifyUrl(): string {
  const explicit = process.env.GRAPH_NOTIFY_URL?.trim();
  if (explicit) return explicit;
  // Not VERCEL_URL: that is the per-deployment hostname, which changes on
  // every push, and a subscription outlives the deployment that made it.
  return "https://erp.atlantisutility.com/api/graph/notify";
}

function db() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } },
  );
}

export interface Held {
  /** Graph's subscription id. */
  id: string;
  mailbox: string;
  kind: Kind;
  expires: string;
}

export async function heldSubscriptions(): Promise<Held[]> {
  const { data, error } = await db()
    .from("settings")
    .select("value")
    .eq("key", STATE_KEY)
    .maybeSingle();
  if (error) throw error;
  const value = (data?.value ?? {}) as { subscriptions?: Held[] };
  return Array.isArray(value.subscriptions) ? value.subscriptions : [];
}

async function remember(all: Held[]): Promise<void> {
  const { error } = await db()
    .from("settings")
    .upsert({ key: STATE_KEY, value: { subscriptions: all, updatedAt: new Date().toISOString() } });
  if (error) throw error;
}

async function graph(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
): Promise<{ ok: boolean; status: number; json: Record<string, unknown> }> {
  const token = await getGraphToken("MS_CALENDAR");
  const res = await fetch(`https://graph.microsoft.com/v1.0${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  const json = res.status === 204 ? {} : ((await res.json().catch(() => ({}))) as Record<string, unknown>);
  return { ok: res.ok, status: res.status, json };
}

function expiryIso(): string {
  return new Date(Date.now() + LIFETIME_MINUTES * 60_000).toISOString();
}

/** What a notification's clientState has to equal. Per kind, so a leaked one
 *  for the calendar cannot be replayed to trigger a mailbox read. */
export function clientStateFor(kind: Kind): string {
  return `${process.env.GRAPH_WEBHOOK_SECRET ?? ""}:${kind}`;
}

export interface SyncResult {
  created: number;
  renewed: number;
  removed: number;
  notes: string[];
}

/**
 * Make the set of live subscriptions match the set of people who should have
 * them: create what is missing, push the expiry out on what exists, drop what
 * belongs to somebody who has since been switched off.
 *
 * Safe to run as often as you like - it is a reconciliation, not a step.
 */
export async function syncSubscriptions(wanted: { mailbox: string; kinds: Kind[] }[]): Promise<SyncResult> {
  const out: SyncResult = { created: 0, renewed: 0, removed: 0, notes: [] };
  if (!isSubscribingConfigured()) {
    out.notes.push("GRAPH_WEBHOOK_SECRET isn't set, so nothing can be subscribed safely.");
    return out;
  }

  const held = await heldSubscriptions();
  const byKey = new Map(held.map((h) => [`${h.mailbox}:${h.kind}`, h]));
  const keep: Held[] = [];
  const wantedKeys = new Set<string>();

  for (const { mailbox, kinds } of wanted) {
    for (const kind of kinds) {
      const key = `${mailbox}:${kind}`;
      wantedKeys.add(key);
      const existing = byKey.get(key);

      if (existing) {
        const renew = await graph("PATCH", `/subscriptions/${existing.id}`, {
          expirationDateTime: expiryIso(),
        });
        if (renew.ok) {
          keep.push({ ...existing, expires: String(renew.json.expirationDateTime ?? expiryIso()) });
          out.renewed += 1;
          continue;
        }
        // A subscription Graph has already forgotten cannot be renewed, only
        // replaced - so fall through and make a new one rather than leaving
        // the mailbox silently unwatched.
        out.notes.push(`${key}: renewal failed (${renew.status}), making a new one`);
      }

      const made = await graph("POST", "/subscriptions", {
        changeType: CHANGE_TYPE[kind],
        notificationUrl: notifyUrl(),
        resource: RESOURCE[kind](mailbox),
        expirationDateTime: expiryIso(),
        clientState: clientStateFor(kind),
        latestSupportedTlsVersion: "v1_2",
      });

      if (!made.ok) {
        const err = (made.json.error ?? {}) as Record<string, string>;
        out.notes.push(`${key}: could not subscribe (${made.status} ${err.code ?? ""}) ${String(err.message ?? "").slice(0, 160)}`);
        continue;
      }
      keep.push({
        id: String(made.json.id ?? ""),
        mailbox,
        kind,
        expires: String(made.json.expirationDateTime ?? expiryIso()),
      });
      out.created += 1;
    }
  }

  for (const h of held) {
    if (wantedKeys.has(`${h.mailbox}:${h.kind}`)) continue;
    const gone = await graph("DELETE", `/subscriptions/${h.id}`);
    out.removed += 1;
    if (!gone.ok && gone.status !== 404) {
      out.notes.push(`${h.mailbox}:${h.kind}: Graph wouldn't drop it (${gone.status})`);
    }
  }

  await remember(keep);
  return out;
}

/**
 * The morning text.
 *
 * Once a day, early, each person who has asked for it gets at most one
 * message listing what is coming that they would not otherwise see, because
 * they are not at a desk. One message, not one per entry: a phone that
 * buzzes four times at seven in the morning is a phone that gets silenced.
 *
 * What has already been sent is remembered in `settings`, so a meeting three
 * days out is mentioned once, when it first comes into view, and then again
 * on the morning it happens - and never on the two mornings in between. That
 * second mention is deliberate: "in three days" is useful to plan around and
 * useless as a reminder.
 *
 * Nothing here is reversible. A text cannot be unsent, so every stage fails
 * closed: no calendar permission sends nothing, a refusal from the model
 * sends nothing, a missing or malformed phone number sends nothing, and the
 * switch on the employee record is off until a person turns it on.
 */

import { createClient } from "@supabase/supabase-js";
import { upcomingEvents, isCalendarForbidden, type CalendarEvent } from "./calendar";
import { judge, type Verdict } from "./judge";
import { resolveSender, sendAlert, asSendable, isSmsConfigured, type Sender } from "./sms";
import { takeUsage } from "@/lib/email-intel/analyze";

/** How far ahead to look. Three days covers a long weekend from its Friday. */
const LOOKAHEAD_HOURS = 72;

/** Where the "already told them" record lives. */
const STATE_KEY = "calendar-alerts:sent";

/** Forget an entry this long after it was sent, so the row cannot grow forever. */
const FORGET_AFTER_DAYS = 30;

const OFFICE_TZ = "America/Los_Angeles";

function db() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } },
  );
}

export interface Recipient {
  name: string;
  email: string;
  mobile: string;
}

/**
 * Who has asked for this.
 *
 * Three conditions, all of them required, and the switch is the one that
 * matters: `smsAlerts` is absent on every record until somebody deliberately
 * turns it on, so a new employee is never texted because a field was missing.
 */
export async function recipients(): Promise<Recipient[]> {
  const { data, error } = await db().from("employees").select("name, email, status, data");
  if (error) throw error;

  const out: Recipient[] = [];
  for (const row of (data ?? []) as Record<string, unknown>[]) {
    const extra = (row.data ?? {}) as Record<string, unknown>;
    if (extra.smsAlerts !== true) continue;

    const status = String(row.status ?? "").trim().toLowerCase();
    if (status === "inactive" || status === "terminated" || status === "offboarded") continue;

    const email = String(row.email ?? "").trim().toLowerCase();
    if (!email.endsWith("@atlantisutility.com")) continue;

    const mobile = asSendable(String(extra.phone ?? ""));
    if (!mobile) continue;

    out.push({ name: String(row.name ?? email), email, mobile });
  }
  return out.sort((a, b) => a.email.localeCompare(b.email));
}

type SentState = Record<string, Record<string, string>>;

async function readState(): Promise<SentState> {
  const { data, error } = await db()
    .from("settings")
    .select("value")
    .eq("key", STATE_KEY)
    .maybeSingle();
  if (error) throw error;
  const value = (data?.value ?? {}) as Record<string, unknown>;
  const state: SentState = {};
  for (const [mailbox, entries] of Object.entries(value)) {
    if (entries && typeof entries === "object") {
      state[mailbox] = entries as Record<string, string>;
    }
  }
  return state;
}

async function writeState(state: SentState): Promise<void> {
  const cutoff = Date.now() - FORGET_AFTER_DAYS * 864e5;
  const pruned: SentState = {};
  for (const [mailbox, entries] of Object.entries(state)) {
    const kept: Record<string, string> = {};
    for (const [key, at] of Object.entries(entries)) {
      if (Date.parse(at) > cutoff) kept[key] = at;
    }
    if (Object.keys(kept).length) pruned[mailbox] = kept;
  }
  const { error } = await db().from("settings").upsert({ key: STATE_KEY, value: pruned });
  if (error) throw error;
}

/**
 * The key an alert is remembered under.
 *
 * The occurrence id alone would mention a meeting once and never again. The
 * id plus the stage ("ahead" or "today") mentions it twice at most: once
 * when it appears, once on the day.
 */
function alertKey(ev: CalendarEvent, isToday: boolean): string {
  return `${ev.id}:${isToday ? "today" : "ahead"}`;
}

function sameOfficeDay(iso: string, now: Date): boolean {
  const day = (d: Date) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: OFFICE_TZ, dateStyle: "short" }).format(d);
  return Boolean(iso) && day(new Date(iso)) === day(now);
}

/** "Mon 29 Dec, 9:30am", in office time - a UTC clock on a text is a trap. */
function when(ev: CalendarEvent, now: Date): string {
  if (!ev.start) return "";
  const at = new Date(ev.start);
  const today = sameOfficeDay(ev.start, now);
  const date = new Intl.DateTimeFormat("en-GB", {
    timeZone: OFFICE_TZ, weekday: "short", day: "numeric", month: "short",
  }).format(at);
  if (ev.isAllDay) return today ? "Today, all day" : `${date}, all day`;
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone: OFFICE_TZ, hour: "numeric", minute: "2-digit",
  })
    .format(at)
    .replace(" AM", "am")
    .replace(" PM", "pm");
  return today ? `Today ${time}` : `${date}, ${time}`;
}

export function compose(items: Verdict[], now: Date): string {
  // In time order. The model answers in whatever order it worked through
  // them, which put Wednesday above Tuesday the first time this ran - and a
  // list of times that does not climb is a list nobody trusts.
  const ordered = [...items].sort((a, b) => a.event.start.localeCompare(b.event.start));
  const lines = ["Atlantis: what's coming up.", ""];
  for (const { event, why } of ordered) {
    lines.push(when(event, now));
    lines.push(event.subject);
    if (why) lines.push(why);
    lines.push("");
  }
  lines.push("Full details in the ERP.");
  return lines.join("\n");
}

export interface RunResult {
  checked: number;
  texted: number;
  notes: string[];
  costUsd: number;
}

export async function runCalendarAlerts(
  opts: {
    dryRun?: boolean;
    /**
     * Just these mailboxes. Set when a calendar change notification brings
     * us here: one person's diary moved, and reading the other six would be
     * work nobody asked for. Absent means everybody, which is the morning run.
     */
    only?: string[];
  } = {},
): Promise<RunResult> {
  const notes: string[] = [];
  const now = new Date();
  const wanted = opts.only?.map((m) => m.trim().toLowerCase());
  const people = (await recipients()).filter((p) => !wanted || wanted.includes(p.email));

  if (people.length === 0) {
    return { checked: 0, texted: 0, notes: ["Nobody has the alert switched on."], costUsd: 0 };
  }
  if (!isSmsConfigured()) {
    return { checked: 0, texted: 0, notes: ["RingLogix isn't configured, so nothing can be sent."], costUsd: 0 };
  }

  let sender: Sender | null = null;
  try {
    sender = await resolveSender();
  } catch (err) {
    notes.push(`Couldn't work out which number to send from: ${String(err).slice(0, 120)}`);
  }
  if (!sender) {
    return { checked: 0, texted: 0, notes: [...notes, "No SMS number of ours to send from."], costUsd: 0 };
  }

  const state = await readState();
  const horizon = new Date(now.getTime() + LOOKAHEAD_HOURS * 3600_000);
  let texted = 0;

  for (const person of people) {
    let events: CalendarEvent[];
    try {
      events = await upcomingEvents({ mailbox: person.email, from: now, to: horizon });
    } catch (err) {
      if (isCalendarForbidden(err)) {
        notes.push(
          `${person.email}: Microsoft refused the calendar. The Azure app needs ` +
            `Calendars.Read as an application permission, with admin consent.`,
        );
        // Every mailbox will fail the same way; one note is the finding.
        break;
      }
      notes.push(`${person.email}: ${String(err).slice(0, 140)}`);
      continue;
    }

    if (events.length === 0) {
      notes.push(`${person.email}: nothing on the calendar for the next ${LOOKAHEAD_HOURS} hours.`);
      continue;
    }

    const worth = await judge(events);
    const already = state[person.email] ?? {};
    const fresh = worth.filter((v) => !already[alertKey(v.event, sameOfficeDay(v.event.start, now))]);

    if (fresh.length === 0) {
      notes.push(
        `${person.email}: ${events.length} entries, ${worth.length} worth knowing, all already sent.`,
      );
      continue;
    }

    const text = compose(fresh, now);
    const result = await sendAlert({ sender, to: person.mobile, text, dryRun: opts.dryRun });

    if (result.sent) {
      texted += 1;
      const entries = { ...already };
      for (const v of fresh) entries[alertKey(v.event, sameOfficeDay(v.event.start, now))] = now.toISOString();
      state[person.email] = entries;
      notes.push(`${person.email}: texted ${fresh.length} item(s).`);
    } else {
      notes.push(`${person.email}: not sent (${result.reason}); ${fresh.length} item(s) would have gone.`);
    }
  }

  if (!opts.dryRun) await writeState(state);

  return { checked: people.length, texted, notes, costUsd: takeUsage().costUsd };
}

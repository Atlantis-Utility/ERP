/**
 * Reading somebody's calendar from a cron.
 *
 * The page at /api/outlook-calendar/events reads a calendar too, but it
 * reads *yours*: it refreshes the `outlook_refresh` cookie your browser is
 * carrying and asks Graph for `/me/calendarView`. A cron has no browser and
 * no cookie, so that route is no use here - nothing runs at 7am on behalf of
 * a person who is asleep.
 *
 * So this asks as the application instead, the same way the nightly mail
 * pass does, and names the mailbox in the path rather than saying "me".
 * That needs `Calendars.Read` as an *application* permission on the Azure
 * app, with admin consent. Without it every call here is a flat 403 and
 * `calendarUnavailable` says so in those words rather than returning an
 * empty day, because an empty day and a locked door look identical from the
 * outside and only one of them is worth waking somebody about.
 *
 * The query is deliberately the same shape as the browser route's - same
 * `calendarView`, same `$select`, same `Prefer: outlook.timezone="UTC"`.
 * calendarView rather than `/events` because it expands recurrences: a
 * weekly standing call is one `event` row and a different occurrence every
 * week, and the occurrence is the thing somebody needs telling about.
 */

import { getGraphToken } from "@/lib/microsoft/graph";

/** Graph says 403 with this code when the app has no Calendars permission. */
export const CALENDAR_FORBIDDEN = "CALENDAR_FORBIDDEN";

export function isCalendarForbidden(err: unknown): boolean {
  return err instanceof Error && err.message === CALENDAR_FORBIDDEN;
}

export interface CalendarEvent {
  /** Stable per occurrence, so the same meeting is never texted twice. */
  id: string;
  subject: string;
  /** ISO, UTC. */
  start: string;
  end: string;
  isAllDay: boolean;
  location: string;
  organizer: string;
  /** Display names, not addresses - an SMS has no room for addresses. */
  attendees: string[];
  preview: string;
  webLink: string;
}

function text(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/**
 * Graph answers a `Prefer: outlook.timezone="UTC"` request with a naive
 * date-time string and the zone in a field beside it. `new Date()` reads a
 * naive string as *local*, which on a server in UTC is harmless and on a
 * laptop in California is eight hours of silent error - so the Z is put back
 * explicitly rather than left to the runtime.
 */
function asUtc(slot: unknown): string {
  const raw = text((slot as Record<string, unknown> | null)?.dateTime);
  if (!raw) return "";
  return raw.endsWith("Z") ? raw : `${raw}Z`;
}

export async function upcomingEvents(opts: {
  mailbox: string;
  from: Date;
  to: Date;
  top?: number;
}): Promise<CalendarEvent[]> {
  const { mailbox, from, to, top = 100 } = opts;
  const token = await getGraphToken("MS_CALENDAR");

  const url = new URL(
    `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(mailbox)}/calendarView`,
  );
  url.searchParams.set("startDateTime", from.toISOString());
  url.searchParams.set("endDateTime", to.toISOString());
  url.searchParams.set("$orderby", "start/dateTime");
  url.searchParams.set("$top", String(top));
  url.searchParams.set(
    "$select",
    "id,subject,start,end,isAllDay,webLink,location,organizer,attendees,bodyPreview",
  );

  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${token}`, Prefer: 'outlook.timezone="UTC"' },
    cache: "no-store",
  });

  if (res.status === 403) throw new Error(CALENDAR_FORBIDDEN);
  if (!res.ok) {
    throw new Error(`Graph calendarView failed for ${mailbox}: ${res.status}`);
  }

  const body = (await res.json()) as { value?: Record<string, unknown>[] };

  return (body.value ?? []).map((e) => {
    const organizer = (e.organizer as Record<string, unknown> | null)?.emailAddress as
      | Record<string, unknown>
      | undefined;
    const attendees = (e.attendees as Record<string, unknown>[] | undefined) ?? [];
    return {
      id: text(e.id),
      subject: text(e.subject) || "(no title)",
      start: asUtc(e.start),
      end: asUtc(e.end),
      isAllDay: e.isAllDay === true,
      location: text((e.location as Record<string, unknown> | null)?.displayName),
      organizer: text(organizer?.name) || text(organizer?.address),
      attendees: attendees
        .map((a) => {
          const who = a.emailAddress as Record<string, unknown> | undefined;
          return text(who?.name) || text(who?.address);
        })
        .filter(Boolean)
        .slice(0, 12),
      preview: text(e.bodyPreview).replace(/\s+/g, " ").slice(0, 400),
      webLink: text(e.webLink),
    };
  });
}

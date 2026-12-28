/**
 * Which of today's calendar entries is worth a text message.
 *
 * The bar is deliberately high, and the reason is the medium. Email is a
 * list you choose to open; a text arrives on a phone that is on a kitchen
 * table on a public holiday. Three useless ones and the fourth, the one that
 * mattered, gets swiped away with the rest - so the failure this guards
 * against is not "missed something", it is "stopped reading".
 *
 * Two stages, cheapest first.
 *
 *   obviouslyNot  is free and catches the bulk of a working calendar: the
 *     focus blocks, the lunches, the declined invitations, the holiday
 *     markers. No model is paid to read "Busy".
 *
 *   judge         sees only what survives, and decides one thing per entry:
 *     would somebody who is off for the day want to be told about this
 *     before it happens? It writes the reason in the words that go into the
 *     text, because a reason rewritten afterwards is a reason nobody checked.
 */

import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { client, record } from "@/lib/email-intel/analyze";
import type { CalendarEvent } from "./calendar";

const JUDGE_MODEL = "claude-haiku-5-5";

/**
 * Titles that are a state of the day rather than an appointment. Matched
 * whole, lowercased: "lunch" is noise and "Lunch with Dan at PMD" is not,
 * and a substring match would lose the second one.
 */
const NOISE_TITLES = new Set([
  "busy", "free", "tentative", "lunch", "lunch break", "break", "focus",
  "focus time", "deep work", "no meetings", "ooo", "out of office", "pto",
  "holiday", "work from home", "wfh", "gym", "commute", "travel", "blocked",
  "personal", "private", "placeholder", "hold", "tbd",
]);

export function obviouslyNot(ev: CalendarEvent): boolean {
  const title = ev.subject.trim().toLowerCase();
  if (!title || title === "(no title)") return true;
  if (NOISE_TITLES.has(title)) return true;
  // An all-day entry with nobody on it is a marker someone put on their own
  // calendar - a birthday, a reminder that the office is shut. Real all-day
  // commitments (a site visit, a conference) carry other people.
  if (ev.isAllDay && ev.attendees.length === 0) return true;
  return false;
}

const VerdictSchema = z.object({
  index: z.number().int().describe("The entry number, copied back exactly"),
  alert: z
    .boolean()
    .describe(
      "true only if somebody away from their desk would want a text about this before it happens",
    ),
  why: z
    .string()
    .describe(
      "Why it matters, in at most 10 words, written to be read on a phone. " +
        "Name the customer or the person if there is one. Empty when alert is false. " +
        "Never say when it happens and never repeat the title: the text already " +
        "carries both on the lines above this one.",
    ),
});

const BatchSchema = z.object({
  verdicts: z.array(VerdictSchema),
});

const SYSTEM = `You decide which calendar entries are worth sending somebody a text message about.

The person receiving the text is an owner of a small telecoms company in Ventura, California. They are away from their desk - a weekend, a public holiday, an evening - and they are not reading email. A text will reach them wherever they are.

Say yes when missing it would cost something that cannot be recovered afterwards:
- a meeting or call with a customer, a supplier or a candidate
- a cutover, a porting date, a scheduled service change or an installation
- a deadline, an expiry, a renewal or a date something must be filed by
- anything where other people are waiting on this person to appear or to act

Say no to everything that is only a shape in the day:
- blocks someone put on their own calendar to protect time
- recurring internal routine with no decision attached to it
- reminders of things already done
- anything with no one else involved and nothing to deliver

When it is borderline, say no. A text that did not need sending costs more than it looks: it teaches the person to stop reading the next one.

The reason you write is one line of a text message that already shows the date, the time and the title above it. So do not restate any of those. Write only the thing a person could not work out from the title: who is waiting, what happens if it slips, what they have to bring. If there is nothing to add, write nothing and let the title stand on its own.`;

export interface Verdict {
  event: CalendarEvent;
  why: string;
}

/**
 * Returns only the entries worth alerting on, each with the sentence that
 * goes into the text.
 */
export async function judge(events: CalendarEvent[]): Promise<Verdict[]> {
  const candidates = events.filter((e) => !obviouslyNot(e));
  if (candidates.length === 0) return [];

  const lines = candidates.map((e, i) => {
    const when = e.isAllDay
      ? `${e.start.slice(0, 10)} (all day)`
      : `${e.start.slice(0, 16).replace("T", " ")} UTC`;
    return [
      `## Entry ${i + 1}`,
      `Title: ${e.subject}`,
      `When: ${when}`,
      e.location ? `Where: ${e.location}` : null,
      e.organizer ? `Organiser: ${e.organizer}` : null,
      e.attendees.length ? `With: ${e.attendees.join(", ")}` : "With: nobody else",
      e.preview ? `Notes: ${e.preview}` : null,
    ]
      .filter(Boolean)
      .join("\n");
  });

  const response = await client().messages.parse({
    model: JUDGE_MODEL,
    max_tokens: 8000,
    system: SYSTEM,
    // One yes/no against a written rubric. Depth buys nothing here and is
    // billed as output.
    output_config: { effort: "low", format: zodOutputFormat(BatchSchema) },
    messages: [
      {
        role: "user",
        content: `Decide on these ${candidates.length} calendar entries.\n\n${lines.join("\n\n")}`,
      },
    ],
  });

  record(JUDGE_MODEL, response.usage);

  // A refusal is "we could not decide", and the safe reading of that for a
  // feature that texts people is to send nothing rather than send everything.
  if (response.stop_reason === "refusal") return [];

  const parsed = response.parsed_output;
  if (!parsed) return [];

  const out: Verdict[] = [];
  for (const v of parsed.verdicts) {
    if (!v.alert) continue;
    const event = candidates[v.index - 1];
    if (!event) continue;
    out.push({ event, why: v.why.trim() });
  }
  return out;
}

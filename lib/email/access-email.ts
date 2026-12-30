import { escapeHtml } from "./escape-html";
import { EMAIL, emailButton, emailHero, emailShell, emailText } from "./theme";

/** The kinds of thing one person can hand to another. */
export type SharedKind = "note" | "campaign" | "lead" | "vault";

const WHAT: Record<SharedKind, { noun: string; verb: string }> = {
  note: { noun: "note", verb: "shared a note with you" },
  campaign: { noun: "call sheet", verb: "given you access to a call sheet" },
  lead: { noun: "lead", verb: "given you access to some leads" },
  vault: { noun: "vault entry", verb: "shared a vault entry with you" },
};

/**
 * "X shared Y with you", and a link straight to it.
 *
 * Sharing something in the app is silent otherwise: the person it was
 * handed to finds out when they next happen to look, which for a call sheet
 * they are expected to work is too late to be useful.
 *
 * It deliberately carries no detail beyond the name - a vault entry's
 * subject matter has no business sitting in an inbox. The link is where the
 * content is, behind the sign-in that governs it.
 */
export function buildAccessEmail(opts: {
  kind: SharedKind;
  /** What it's called: the note's title, the campaign's name. */
  name: string;
  /** First name is enough; the mail is to a colleague. */
  toName?: string | null;
  fromName?: string | null;
  /** "can edit" / "read-only", when the share has levels. */
  level?: string | null;
  url: string;
}): { subject: string; html: string } {
  const C = EMAIL;
  const what = WHAT[opts.kind];
  const name = escapeHtml(opts.name || `a ${what.noun}`);
  const to = opts.toName ? escapeHtml(opts.toName.split(" ")[0]) : null;
  const from = opts.fromName ? escapeHtml(opts.fromName) : "Someone";
  const url = escapeHtml(opts.url);
  const level = opts.level ? escapeHtml(opts.level) : null;

  const subject = `${from} shared ${opts.name || `a ${what.noun}`} with you`;

  const html = emailShell({
    label: "Shared with you",
    preheader: `${from} has ${what.verb}.`,
    rows: [
      emailHero({ eyebrow: to ? `Hi ${to}` : "Hello", title: name, lead: `${from} has ${what.verb}${level ? ` (${level})` : ""}.` }),
      emailButton(url, `Open the ${what.noun}`),
      emailText([`<span style="font-size:13px;line-height:22px;color:${C.subtle};word-break:break-all;">You'll need to be signed in. If the button doesn't open it, copy this into your browser:<br>${url}</span>`]),
    ].join(""),
    footer: "Sent by the Atlantis Utility app because something was shared with you.",
  });

  return { subject, html };
}

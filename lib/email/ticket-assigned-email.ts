import { escapeHtml } from "./escape-html";
import { EMAIL, emailButton, emailHero, emailShell, emailText } from "./theme";

/**
 * "This ticket is yours now", and a link straight to it.
 *
 * Assigning a ticket was silent. The in-app notification list is no help
 * here - lib/notifications keeps it in localStorage, so a notification
 * raised in one person's browser never reaches the person it is about -
 * which leaves email as the only channel that actually arrives.
 *
 * It carries what somebody needs to decide whether to stop what they are
 * doing: who it is for, whose ticket it was, how urgent, and the subject
 * line. Not the conversation itself - a customer's problem has no business
 * being copied into a second inbox - so the link is where the detail is,
 * behind the sign-in that governs it.
 */

const PRIORITY_LABEL: Record<string, string> = {
  urgent: "Urgent",
  high: "High",
  medium: "Medium",
  low: "Low",
};

/** Urgent earns a red chip; the rest are grey. A page of red says nothing. */
const PRIORITY_COLOR: Record<string, string> = {
  urgent: "#be123c",
  high: "#a8620f",
};

export function buildTicketAssignedEmail(opts: {
  /** The ticket's subject line. */
  subject: string;
  /** Manual tickets carry a number; email threads don't. */
  ticketNumber?: number | null;
  /** First name is enough; the mail is to a colleague. */
  toName?: string | null;
  /** Who assigned it. */
  fromName?: string | null;
  /** The customer it's about, when one is recorded. */
  customerName?: string | null;
  priority?: string | null;
  /** Self-assignment is filtered out before this; a reassignment is not. */
  previousAssigneeName?: string | null;
  url: string;
}): { subject: string; html: string } {
  const rawSubject = opts.subject.trim() || "a ticket";
  const ref = opts.ticketNumber ? `#${opts.ticketNumber}` : "";
  const priority = (opts.priority ?? "").toLowerCase();
  const urgent = priority === "urgent";

  // The number goes in the subject line because it is how everyone refers to
  // these out loud, and an inbox of them is unsearchable without it. Only
  // "urgent" earns a prefix - if every assignment shouts, none of them does.
  const lead = urgent ? "Urgent — assigned to you" : "Assigned to you";
  const subject = `${lead}: ${ref ? `${ref} ` : ""}${rawSubject}`;

  const to = opts.toName ? escapeHtml(opts.toName.split(" ")[0]) : null;
  const from = opts.fromName ? escapeHtml(opts.fromName) : "Someone";
  const safeSubject = escapeHtml(rawSubject);
  const url = escapeHtml(opts.url);
  const customer = opts.customerName?.trim() ? escapeHtml(opts.customerName.trim()) : null;
  const priorityLabel = PRIORITY_LABEL[priority] ?? null;
  const previous = opts.previousAssigneeName?.trim()
    ? escapeHtml(opts.previousAssigneeName.trim())
    : null;

  const C = EMAIL;
  const facts: Array<[string, string]> = [];
  if (ref) facts.push(["Ticket", escapeHtml(ref)]);
  if (customer) facts.push(["Customer", customer]);
  if (priorityLabel) facts.push(["Priority", `<span style="color:${PRIORITY_COLOR[priority] ?? C.ink};">${priorityLabel}</span>`]);
  if (previous) facts.push(["Was with", previous]);
  const table = facts.length
    ? `<tr><td style="padding:0 44px 16px 44px;"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#ffffff;border:1px solid ${C.line};border-radius:16px;">${facts.map(([k, v], i) => `<tr><td style="padding:14px 22px;width:110px;font-size:14px;color:${C.subtle};${i ? `border-top:1px solid ${C.soft};` : ""}">${k}</td><td style="padding:14px 22px 14px 0;font-size:15px;font-weight:600;color:${C.ink};${i ? `border-top:1px solid ${C.soft};` : ""}">${v}</td></tr>`).join("")}</table></td></tr>`
    : "";

  const html = emailShell({
    label: urgent ? "Urgent ticket" : "Support ticket",
    preheader: `${from} assigned you a ticket: ${safeSubject}`,
    rows: [
      emailHero({ eyebrow: to ? `Hi ${to}` : "Hello", title: safeSubject, lead: `${from} has assigned this support ticket to you.` }),
      table,
      emailButton(url, "Open the ticket"),
      emailText([`<span style="font-size:13px;line-height:22px;color:${C.subtle};word-break:break-all;">You'll need to be signed in. If the button doesn't open it, copy this into your browser:<br>${url}</span>`]),
    ].join(""),
    footer: "Sent by the Atlantis Utility app because a ticket was assigned to you.",
  });

  return { subject, html };
}

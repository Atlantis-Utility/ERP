import { escapeHtml } from "./escape-html";
import { EMAIL, emailHero, emailSection, emailShell } from "./theme";

// Internal "here's what the customer said" copy sent to the ticket's
// assignee + all admins once a review request is answered — separate from
// ticket-review-email.ts, which is the customer-facing ask for a rating.
export function buildFeedbackNotificationEmail(opts: {
  customerName: string;
  subject: string;
  rating: number;
  feedback: string | null;
  assigneeName: string | null;
}): { subject: string; html: string } {
  const C = EMAIL;
  const customerName = escapeHtml(opts.customerName);
  const subject = escapeHtml(opts.subject);
  const feedback = opts.feedback ? escapeHtml(opts.feedback) : null;
  const assigneeName = opts.assigneeName ? escapeHtml(opts.assigneeName) : null;
  const { rating } = opts;

  const stars = `<span style="color:${C.brand};font-size:22px;letter-spacing:2px;">${"★".repeat(rating)}</span><span style="color:#e3d8cf;font-size:22px;letter-spacing:2px;">${"★".repeat(5 - rating)}</span>`;
  const facts: Array<[string, string]> = [
    ["Customer", customerName || "-"],
    ["Ticket", subject || "-"],
    ["Assigned to", assigneeName || "Unassigned"],
    ["Rating", stars],
  ];
  const table = `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#ffffff;border:1px solid ${C.line};border-radius:16px;">${facts.map(([k, v], i) => `<tr><td style="padding:14px 22px;width:120px;font-size:14px;color:${C.subtle};${i ? `border-top:1px solid ${C.soft};` : ""}">${k}</td><td style="padding:14px 22px 14px 0;font-size:15px;font-weight:600;color:${C.ink};${i ? `border-top:1px solid ${C.soft};` : ""}">${v}</td></tr>`).join("")}</table>`;

  const html = emailShell({
    label: "Customer feedback",
    preheader: `${rating} of 5 stars from ${customerName || "a customer"}.`,
    rows: [
      emailHero({ eyebrow: "Customer feedback", title: `${rating} of 5 stars`, lead: "A customer answered the review request for a closed ticket." }),
      `<tr><td style="padding:0 44px 16px 44px;">${table}</td></tr>`,
      emailSection("Their comments", feedback
        ? `<div style="border-left:3px solid ${C.brand};padding:4px 0 4px 16px;font-size:16px;line-height:27px;color:${C.body};white-space:pre-wrap;">${feedback}</div>`
        : `<p style="margin:0;font-size:15px;color:${C.subtle};font-style:italic;">No additional comments left.</p>`),
    ].join(""),
    footer: "Sent to the ticket's assignee and the administrators.",
  });

  return { subject: `Customer Feedback: ${rating}★: ${opts.subject || "Ticket"}`, html };
}

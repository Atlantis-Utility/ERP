import { escapeHtml } from "./escape-html";
import { EMAIL, emailHero, emailShell, emailText } from "./theme";

// Star links only pre-select a rating on the feedback page — they don't
// submit anything by themselves. Email security scanners (e.g. Outlook Safe
// Links) "pre-click" links to check them for safety, so a link that recorded
// a rating on GET would silently corrupt real ratings; the page requires an
// explicit confirm click before it POSTs anything.
function starLink(appUrl: string, token: string, rating: number): string {
  return `${appUrl}/feedback/${token}?rating=${rating}`;
}

export function buildTicketReviewEmail(opts: {
  customerName: string;
  subject: string;
  token: string;
  appUrl: string;
}): { subject: string; html: string } {
  const { customerName, subject, token, appUrl } = opts;

  const C = EMAIL;
  const stars = [1, 2, 3, 4, 5]
    .map(
      (n) => `<a href="${starLink(appUrl, token, n)}" title="${n} star${n === 1 ? "" : "s"}" style="display:inline-block;margin:0 6px;text-decoration:none;color:${C.brand};font-size:36px;line-height:1;">★</a>`,
    )
    .join("");

  const html = emailShell({
    label: "Support",
    preheader: "Your ticket is resolved. How did we do?",
    rows: [
      emailHero({ eyebrow: "Ticket resolved", title: "How did we do?", lead: `Your support ticket, "${escapeHtml(subject)}", has been resolved.` }),
      emailText([`Dear ${escapeHtml(customerName)},`, "Thank you for contacting Atlantis Utility. We'd appreciate a moment of your time to rate your recent experience with our support team:"]),
      `<tr><td align="center" style="padding:4px 44px 24px 44px;"><div style="background-color:#ffffff;border:1px solid ${C.line};border-radius:16px;padding:18px 12px;">${stars}</div></td></tr>`,
      emailText(["Thank you for being a valued Atlantis Utility customer.", `<span style="color:${C.subtle};">Sincerely,</span><br><strong style="color:${C.ink};">The Atlantis Utility Support Team</strong>`]),
    ].join(""),
    footer: "",
  });

  return { subject: "Your Support Ticket Has Been Resolved", html };
}

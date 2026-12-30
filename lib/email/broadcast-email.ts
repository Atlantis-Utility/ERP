import { escapeHtml } from "./escape-html";
import { EMAIL, emailButton, emailShell } from "./theme";

/**
 * The customer-facing bulletin: outages, maintenance, news, offers.
 *
 * One shell for all of them, so an outage notice and a price change arrive
 * looking like the same company wrote them. What changes between kinds is a
 * single accent colour and the label above the headline - a customer
 * skimming their inbox at 7am should be able to tell "your internet is down"
 * from "we have an offer" without reading a word of the body.
 *
 * Built from plain text the sender types, never raw HTML: everything here is
 * escaped. A broadcast goes to hundreds of people at once and nobody is
 * reviewing the markup on the way out.
 *
 * Rendered on the client for the preview and on the server for the send,
 * from this one function, so what was approved is what goes.
 */

export type BroadcastKind = "outage" | "maintenance" | "restored" | "news" | "promotion" | "custom";

interface KindStyle {
  /** The label above the headline. Empty for a plain message. */
  eyebrow: string;
  accent: string;
}

const KIND: Record<BroadcastKind, KindStyle> = {
  outage:      { eyebrow: "Service disruption",  accent: "#be123c" },
  maintenance: { eyebrow: "Planned maintenance", accent: "#a8620f" },
  restored:    { eyebrow: "Service restored",    accent: "#15803d" },
  news:        { eyebrow: "Service update",      accent: "#e8952b" },
  promotion:   { eyebrow: "",                    accent: "#e8952b" },
  custom:      { eyebrow: "",                    accent: "#e8952b" },
};

export interface BroadcastDetail {
  label: string;
  value: string;
}

export interface BroadcastContent {
  kind: BroadcastKind;
  headline: string;
  /** Plain text. A blank line starts a new paragraph. */
  body: string;
  /** The facts a customer wants at a glance: area, window, expected back. */
  details: BroadcastDetail[];
  cta?: { label: string; url: string } | null;
}

/** Who it's from, in the footer. Not configurable - it's us. */
const SUPPORT_EMAIL = "ticket@atlantisutility.com";
const SUPPORT_PHONE = "(805) 500-8080";

function paragraphs(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map(
      (block) =>
        `<p style="margin:0 0 18px;">${escapeHtml(block).replace(/\n/g, "<br/>")}</p>`,
    )
    .join("");
}

export function buildBroadcastEmail(
  content: BroadcastContent,
  opts: { customerName?: string | null } = {},
): { html: string } {
  const style = KIND[content.kind] ?? KIND.custom;
  const name = opts.customerName?.trim();
  // A company name in the greeting, not a person's: the address on file is
  // the account's, and "Dear Accounts Payable" is worse than "Hello".
  const greeting = name ? `Hi ${escapeHtml(name)},` : "Hello,";

  const details = content.details.filter((d) => d.label.trim() && d.value.trim());

  const C = EMAIL;
  const headline = content.headline.trim();
  const hero = `<tr><td style="padding:40px 44px 8px 44px;">
    ${style.eyebrow ? `<div style="font-size:15px;line-height:22px;font-weight:600;color:${style.accent};margin:0 0 10px 0;">${escapeHtml(style.eyebrow)}</div>` : ""}
    ${headline ? `<div style="font-size:32px;line-height:38px;font-weight:800;color:${C.ink};letter-spacing:-1px;margin:0 0 24px 0;">${escapeHtml(headline)}</div>` : ""}
  </td></tr>`;
  const body = `<tr><td style="padding:0 44px 6px 44px;font-family:${C.font};font-size:16px;line-height:27px;color:${C.body};">
    <p style="margin:0 0 18px;">${greeting}</p>${paragraphs(content.body)}</td></tr>`;
  const facts = details.length
    ? `<tr><td style="padding:0 44px 18px 44px;"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#ffffff;border:1px solid ${C.line};border-radius:16px;">${details
        .map(
          (d, i) => `<tr><td style="padding:14px 22px;font-size:14px;color:${C.subtle};white-space:nowrap;vertical-align:top;${i ? `border-top:1px solid ${C.soft};` : ""}">${escapeHtml(d.label.trim())}</td><td style="padding:14px 22px 14px 0;font-size:15px;font-weight:600;color:${C.ink};${i ? `border-top:1px solid ${C.soft};` : ""}">${escapeHtml(d.value.trim())}</td></tr>`,
        )
        .join("")}</table></td></tr>`
    : "";
  const cta = content.cta?.label.trim() && content.cta.url.trim() ? emailButton(escapeHtml(content.cta.url.trim()), escapeHtml(content.cta.label.trim())) : "";

  const html = emailShell({
    label: style.eyebrow || "Customer update",
    preheader: headline || style.eyebrow || "An update from Atlantis Utility",
    rows: hero + body + facts + cta,
    footer: `Questions? Reply to this email or call ${escapeHtml(SUPPORT_PHONE)} and we'll pick it up. Support: ${escapeHtml(SUPPORT_EMAIL)}`,
  });

  return { html };
}

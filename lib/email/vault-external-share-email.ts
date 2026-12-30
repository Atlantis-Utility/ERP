import { escapeHtml } from "./escape-html";
import { EMAIL, emailButton, emailHero, emailShell, emailText } from "./theme";

/**
 * "Login details for X, from Y at Atlantis Utility", to someone outside the
 * company.
 *
 * The credential itself is never in the mail. Inboxes are forwarded,
 * searched, synced to phones and kept for years; a link that stops working
 * on a date the sender picked is the whole point of sending one instead of
 * pasting the password. The recipient opens it and the page shows the
 * details, in the app's own look.
 *
 * Laid out with tables and inline styles, which is what Outlook and Gmail
 * actually render, in the shared Atlantis email look (lib/email/theme.ts).
 */
export function buildVaultExternalShareEmail(opts: {
  entryName: string;
  recipientName?: string | null;
  senderName: string;
  senderEmail: string;
  message?: string | null;
  url: string;
  /** Already formatted for the sender's zone, e.g. "Thursday, October 23 at 3:00 PM EDT". */
  expiresLabel: string;
  maxViews: number | null;
  /** A 1x1 image whose loading records that the email was opened. */
  trackingPixelUrl?: string;
}): { subject: string; html: string } {
  const pixel = opts.trackingPixelUrl
    ? `<img src="${escapeHtml(opts.trackingPixelUrl)}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0;opacity:0;" />`
    : "";
  const entry = escapeHtml(opts.entryName);
  const to = opts.recipientName?.trim() ? escapeHtml(opts.recipientName.trim().split(/\s+/)[0]) : null;
  const sender = escapeHtml(opts.senderName);
  const senderEmail = escapeHtml(opts.senderEmail);
  const url = escapeHtml(opts.url);
  const expires = escapeHtml(opts.expiresLabel);
  const message = opts.message?.trim() ? escapeHtml(opts.message.trim()).replace(/\n/g, "<br>") : null;

  const subject = `${opts.senderName} shared login details for ${opts.entryName} with you`;

  const limits =
    opts.maxViews === null
      ? `This link stops working on <strong style="color:${EMAIL.ink};">${expires}</strong>.`
      : opts.maxViews === 1
        ? `This link can be opened <strong style="color:${EMAIL.ink};">once</strong>, and stops working on <strong style="color:${EMAIL.ink};">${expires}</strong> either way.`
        : `This link can be opened <strong style="color:${EMAIL.ink};">${opts.maxViews} times</strong>, and stops working on <strong style="color:${EMAIL.ink};">${expires}</strong> either way.`;

  const C = EMAIL;
  const note = (html: string) => emailText([`<span style="font-size:13px;line-height:22px;color:${C.subtle};">${html}</span>`]);
  const html = emailShell({
    label: "Secure share",
    preheader: `Secure link to the login details for ${entry}. It expires ${expires}.`,
    rows: [
      emailHero({ eyebrow: to ? `Hi ${to}` : "Hello", title: `Login details for ${entry}`, lead: `${sender} at Atlantis Utility has shared these with you. Open the secure link to view them.` }),
      message
        ? `<tr><td style="padding:0 44px 22px 44px;"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#ffffff;border:1px solid ${C.line};border-left:4px solid ${C.brand};border-radius:16px;"><tr><td style="padding:16px 22px;font-size:15px;line-height:25px;color:${C.body};"><span style="display:block;font-size:13px;font-weight:700;color:${C.brandInk};margin-bottom:4px;">Message from ${sender}</span>${message}</td></tr></table></td></tr>`
        : "",
      emailButton(url, "View login details"),
      emailText([`<span style="font-size:15px;line-height:25px;">${limits} The details aren&rsquo;t in this email, only behind the link, so please don&rsquo;t forward it.</span>`]),
      note(`If the button doesn&rsquo;t work, paste this into your browser:<br><span style="word-break:break-all;">${url}</span>`),
      note(`Not expecting this? You can ignore it, or reply to ${sender} at <a href="mailto:${senderEmail}" style="color:${C.subtle};">${senderEmail}</a>.`),
    ].join(""),
    footer: "",
  }).replace("</body>", `${pixel}</body>`);

  return { subject, html };
}

/**
 * To the person who sent an outside link: the recipient has opened the
 * login details. Sent once, on the first view, when the sender asked for it.
 * Says who, which entry, when and on what; the full history is in the vault.
 */
export function buildVaultShareViewedEmail(opts: {
  entryName: string;
  ownerName: string | null;
  recipientEmail: string;
  recipientName: string | null;
  /** Already formatted in the sender's zone. */
  viewedAtLabel: string;
  device: string;
  vaultUrl: string;
}): { subject: string; html: string } {
  const entry = escapeHtml(opts.entryName);
  const hi = opts.ownerName ? `Hi ${escapeHtml(opts.ownerName.split(/\s+/)[0])},` : "Hello,";
  const who = opts.recipientName
    ? `${escapeHtml(opts.recipientName)} (${escapeHtml(opts.recipientEmail)})`
    : escapeHtml(opts.recipientEmail);
  const when = escapeHtml(opts.viewedAtLabel);
  const device = opts.device ? escapeHtml(opts.device) : null;
  const vaultUrl = escapeHtml(opts.vaultUrl);

  const subject = `${opts.recipientName || opts.recipientEmail} opened the login details for ${opts.entryName}`;

  const C = EMAIL;
  const rows: Array<[string, string]> = [["Entry", entry], ["Viewed by", who], ["When", when]];
  if (device) rows.push(["Device", device]);
  const table = `<tr><td style="padding:0 44px 16px 44px;"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#ffffff;border:1px solid ${C.line};border-radius:16px;">${rows.map(([k, v], i) => `<tr><td style="padding:14px 22px;width:100px;font-size:14px;color:${C.subtle};vertical-align:top;${i ? `border-top:1px solid ${C.soft};` : ""}">${k}</td><td style="padding:14px 22px 14px 0;font-size:15px;font-weight:600;color:${C.ink};${i ? `border-top:1px solid ${C.soft};` : ""}">${v}</td></tr>`).join("")}</table></td></tr>`;

  const html = emailShell({
    label: "Secure share",
    preheader: `${opts.recipientName || opts.recipientEmail} opened the login details for ${opts.entryName}.`,
    rows: [
      emailHero({ eyebrow: hi.replace(/,$/, ""), title: "Your secure link was opened", lead: `${who} has viewed the login details for <strong style="color:${C.ink};">${entry}</strong> that you shared.` }),
      table,
      emailButton(vaultUrl, "Open the vault"),
      emailText([`<span style="font-size:14px;line-height:23px;color:${C.muted};">Not expected? Revoke the link from the entry&rsquo;s Manage Access, under Outside the organization, and change the password.</span>`]),
    ].join(""),
    footer: "You asked to be told when this link was first opened. You won't get another email for it; every later view is listed in the vault.",
  });

  return { subject, html };
}

import { escapeHtml } from "./escape-html";

/**
 * "We have your request" — the first thing a customer hears back.
 *
 * It goes out automatically, within minutes of their email landing in the
 * ticket mailbox, and before anyone here has read a word of it. So it
 * promises only what is true: that the message arrived and that a person
 * will follow. No ticket number (an email thread doesn't have one), and no
 * guess at a response time nobody has committed to.
 *
 * It stays a plain reply (Atlantis type and colours, no card), because it
 * sits above the customer's quoted message in their own thread.
 *
 * Four lines, deliberately. It is a receipt, not a letter: anything longer
 * is read as the answer and isn't one. It's sent as a reply inside the
 * customer's own thread (lib/tickets/acknowledge.ts), which already quotes
 * what they wrote underneath - so repeating their subject back at them here
 * would just be padding, and a reply lands on the same ticket without being
 * told to.
 */
export function buildTicketAcknowledgementEmail(opts: {
  /** Their name if the mail carried one; without it, no greeting by name. */
  customerName?: string | null;
}): { subject: string; html: string } {
  const name = opts.customerName?.trim();
  const greeting = name ? `Hi ${escapeHtml(name)},` : "Hello,";

  const html = `
    <div style="font-family:Manrope,'Segoe UI',Arial,Helvetica,sans-serif;max-width:560px;color:#3d3733;font-size:16px;line-height:27px;">
      <p style="margin:0 0 18px 0;">${greeting}</p>
      <p style="margin:0 0 18px 0;">We've received your request and opened a ticket for it. One of our representatives will be in touch shortly.</p>
      <p style="margin:0;"><span style="color:#8a7f78;">Thanks,</span><br/><strong style="color:#111111;">Support Team</strong><br/><span style="color:#e8952b;font-weight:700;">Atlantis Utility</span></p>
    </div>
  `;

  return { subject: "We've received your request", html };
}

import { escapeHtml } from "./escape-html";

/** The one-time code that proves it's you before you set or reset a vault passkey. */
export function buildVaultCodeEmail(opts: { code: string }): { subject: string; html: string } {
  const html = `
    <div style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;max-width:520px;margin:0 auto;color:#0a0a0a;">
      <p style="font-size:15px;line-height:1.5;">Hello,</p>
      <p style="font-size:15px;line-height:1.5;">Enter this code in the Atlantis Utility app to set your vault passkey:</p>
      <p style="font-size:30px;font-weight:700;letter-spacing:6px;margin:28px 0;">${escapeHtml(opts.code)}</p>
      <p style="font-size:13px;line-height:1.5;color:#666;">
        The code works once and expires soon. Never share it, we will never ask you for it.
        If you didn't request it, ignore this email and tell an administrator, someone may be signed in as you.
      </p>
      <p style="font-size:12px;color:#bbb;margin-top:28px;">Atlantis Utility</p>
    </div>
  `;
  return { subject: "Your vault verification code", html };
}

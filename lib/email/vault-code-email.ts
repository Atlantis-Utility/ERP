import { escapeHtml } from "./escape-html";
import { EMAIL, emailHero, emailShell, emailText } from "./theme";

/** The one-time code that proves it's you before you set or reset a vault passkey. */
export function buildVaultCodeEmail(opts: { code: string }): { subject: string; html: string } {
  const C = EMAIL;
  const html = emailShell({
    label: "Vault",
    preheader: "Your one-time code to set your vault passkey.",
    rows: [
      emailHero({ eyebrow: "Vault passkey", title: "Your verification code", lead: "Enter this code in the Atlantis Utility app to set your vault passkey." }),
      `<tr><td style="padding:0 44px 24px 44px;"><div style="display:inline-block;background-color:#ffffff;border:1px solid ${C.line};border-radius:16px;padding:16px 26px;font-size:32px;font-weight:800;letter-spacing:8px;color:${C.ink};">${escapeHtml(opts.code)}</div></td></tr>`,
      emailText(["The code works once and expires soon. Never share it, we will never ask you for it. If you didn't request it, ignore this email and tell an administrator: someone may be signed in as you."]),
    ].join(""),
    footer: "",
  });
  return { subject: "Your vault verification code", html };
}

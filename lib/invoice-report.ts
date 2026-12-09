import {
  getInvoices,
  arrearsByCustomer,
  ageReceivables,
  type CustomerArrears,
  type PortalInvoice,
  type ReceivablesBucket,
  formatPortalDate,
} from "./ringlogix-invoices";

/**
 * The month-end receivables report.
 *
 * ## About "about to be suspended"
 *
 * This report does NOT predict what RingLogix will do, because the data
 * says RingLogix is not doing anything predictable. Measured on 2026-12-09
 * against all 207 customers and 1,779 invoices:
 *
 *   - Three accounts are Suspended. All three are *under* their credit
 *     limit (13/550, 33/900, 38/150) and all three have exactly one open
 *     invoice that is not due for another twelve days. By any arrears
 *     measure they are in good standing.
 *   - Meanwhile Slice House Burbank is Open with $1,108 unpaid and an
 *     invoice 110 days past due, and HQ Atlantis Utility is Open at 291
 *     days.
 *   - Only three customers are over their credit limit and all three are
 *     already Terminate, i.e. closed rather than suspended.
 *
 * So neither the credit limit nor the age of the debt explains the
 * Suspended flag. It looks like a state somebody sets by hand, or on a
 * rule we cannot see from here. Inventing a threshold and calling it
 * "about to be suspended" would be dressing a guess up as a warning, and
 * the first time it was wrong nobody would trust the report again.
 *
 * What this reports instead is OUR OWN risk rule, said in those words in
 * the email: an account is flagged when its oldest unpaid invoice is past
 * RISK_DAYS, or when the balance has reached RISK_LIMIT_RATIO of the
 * credit limit. Both numbers are here, both are arbitrary in the sense
 * that we chose them, and both are easy to change once you know what
 * RingLogix actually does.
 */

/** Past this many days overdue, somebody should be making a phone call. */
export const RISK_DAYS = 60;

/** And/or: the balance has eaten this much of the credit limit. */
export const RISK_LIMIT_RATIO = 0.9;

/** Account facts that live on the customer record, not the invoice. */
export interface AccountSnapshot {
  id: string;
  company: string;
  status: string;
  balance: number;
  creditLimit: number;
}

export interface FlaggedAccount extends CustomerArrears {
  status: string;
  balance: number;
  creditLimit: number;
  /** Share of the credit limit used, or null when no limit is on file. */
  limitUsed: number | null;
  /** Why it was flagged, in the words the email prints. */
  reasons: string[];
}

export interface InvoiceReport {
  generatedAt: string;
  /** The billing window the invoices were pulled for. */
  from: string;
  to: string;
  invoiceCount: number;
  /** Everything invoiced in the window. */
  billed: number;
  /** Everything still outstanding. */
  outstanding: number;
  buckets: ReceivablesBucket[];
  /** Everyone who owes anything, worst first. */
  owing: FlaggedAccount[];
  /** The subset past our own risk rule. */
  flagged: FlaggedAccount[];
}

export function buildReport(
  invoices: PortalInvoice[],
  accounts: AccountSnapshot[],
  asOf = new Date(),
): Omit<InvoiceReport, "from" | "to"> {
  const byId = new Map(accounts.map((a) => [String(a.id), a]));

  const owing: FlaggedAccount[] = arrearsByCustomer(invoices, asOf).map((a) => {
    const acct = byId.get(a.customerId);
    const creditLimit = acct?.creditLimit ?? 0;
    const balance = acct?.balance ?? a.owed;
    const limitUsed = creditLimit > 0 ? balance / creditLimit : null;

    const reasons: string[] = [];
    if (a.daysOverdue > RISK_DAYS) reasons.push(`${a.daysOverdue} days past due`);
    if (limitUsed !== null && limitUsed >= RISK_LIMIT_RATIO) {
      reasons.push(`balance is ${Math.round(limitUsed * 100)}% of the credit limit`);
    }
    // Already off: worth saying out loud rather than listing it as if it
    // were a live account somebody can still chase.
    if (/suspend/i.test(acct?.status ?? "")) reasons.push("account already suspended");

    return {
      ...a,
      // The portal renames a closed account by appending "-old000" to the
      // company name, so the name on an old invoice is not the name anyone
      // knows them by. Prefer the customer record's, which is current.
      customer: acct?.company ?? a.customer,
      status: acct?.status ?? "unknown",
      balance,
      creditLimit,
      limitUsed,
      reasons,
    };
  });

  return {
    generatedAt: asOf.toISOString(),
    invoiceCount: invoices.length,
    billed: invoices.reduce((s, i) => s + i.net, 0),
    outstanding: owing.reduce((s, a) => s + a.owed, 0),
    buckets: ageReceivables(invoices, asOf),
    owing,
    flagged: owing.filter((a) => a.reasons.length > 0),
  };
}

const usd = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n || 0);

const esc = (s: string) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * The report as an email.
 *
 * Deliberately plain: tables with inline styles, no images, no external
 * CSS. Mail clients strip stylesheets, and a receivables report that
 * arrives as an unstyled wall of numbers is one nobody reads.
 */
export function reportEmailHtml(report: InvoiceReport, appUrl?: string): string {
  const when = new Date(report.generatedAt).toLocaleDateString("en-US", {
    month: "long", day: "numeric", year: "numeric",
  });

  const cell = "padding:8px 10px;border-bottom:1px solid #eaeaea;font-size:13px;";
  const head = "padding:8px 10px;border-bottom:2px solid #eaeaea;font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:#666;text-align:left;";

  const bucketRows = report.buckets
    .map(
      (b) => `<tr>
        <td style="${cell}">${esc(b.label)}</td>
        <td style="${cell}text-align:right;">${b.count}</td>
        <td style="${cell}text-align:right;font-weight:600;">${usd(b.amount)}</td>
      </tr>`,
    )
    .join("");

  const flaggedRows = report.flagged.length
    ? report.flagged
        .map(
          (a) => `<tr>
            <td style="${cell}">${esc(a.customer)}</td>
            <td style="${cell}text-align:right;font-weight:600;">${usd(a.owed)}</td>
            <td style="${cell}text-align:right;">${a.daysOverdue > 0 ? `${a.daysOverdue}d` : "not due"}</td>
            <td style="${cell}">${esc(a.status)}</td>
            <td style="${cell}color:#b91c1c;">${esc(a.reasons.join("; "))}</td>
          </tr>`,
        )
        .join("")
    : `<tr><td colspan="5" style="${cell}color:#666;">Nobody is past the thresholds this month.</td></tr>`;

  const owingRows = report.owing
    .slice(0, 40)
    .map(
      (a) => `<tr>
        <td style="${cell}">${esc(a.customer)}</td>
        <td style="${cell}text-align:right;">${a.unpaid.length}</td>
        <td style="${cell}text-align:right;font-weight:600;">${usd(a.owed)}</td>
        <td style="${cell}text-align:right;">${a.daysOverdue > 0 ? `${a.daysOverdue}d` : "not due"}</td>
        <td style="${cell}">${esc(a.status)}</td>
      </tr>`,
    )
    .join("");

  const more =
    report.owing.length > 40
      ? `<p style="font-size:12px;color:#666;margin:8px 0 0;">${report.owing.length - 40} more not shown. The full list is on the billing page.</p>`
      : "";

  const link = appUrl
    ? `<p style="font-size:13px;margin:24px 0 0;"><a href="${esc(appUrl)}/billing" style="color:#0070f3;">Open the billing page</a></p>`
    : "";

  return `<!doctype html>
<html><body style="margin:0;padding:24px;background:#fafafa;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#0a0a0a;">
<div style="max-width:720px;margin:0 auto;background:#fff;border:1px solid #eaeaea;border-radius:12px;padding:28px;">

  <h1 style="font-size:18px;margin:0 0 4px;">Receivables — ${esc(when)}</h1>
  <p style="font-size:13px;color:#666;margin:0 0 24px;">
    ${report.invoiceCount} invoices from ${esc(report.from)} to ${esc(report.to)}.
    ${usd(report.billed)} billed, <strong>${usd(report.outstanding)} still outstanding</strong>.
  </p>

  <h2 style="font-size:14px;margin:0 0 8px;">How old the money is</h2>
  <table style="width:100%;border-collapse:collapse;margin-bottom:28px;">
    <tr><th style="${head}">Age</th><th style="${head}text-align:right;">Invoices</th><th style="${head}text-align:right;">Amount</th></tr>
    ${bucketRows}
  </table>

  <h2 style="font-size:14px;margin:0 0 4px;">Worth a phone call</h2>
  <p style="font-size:12px;color:#666;margin:0 0 8px;">
    Our own rule, not RingLogix's: an account is flagged when its oldest unpaid invoice is
    more than ${RISK_DAYS} days past due, or its balance has reached ${Math.round(RISK_LIMIT_RATIO * 100)}%
    of its credit limit. RingLogix does not publish what triggers a suspension, and the accounts
    it has actually suspended do not match either measure — so treat this as our judgement about
    who to chase, not a prediction that service is about to stop.
  </p>
  <table style="width:100%;border-collapse:collapse;margin-bottom:28px;">
    <tr><th style="${head}">Customer</th><th style="${head}text-align:right;">Owed</th><th style="${head}text-align:right;">Oldest</th><th style="${head}">Status</th><th style="${head}">Why</th></tr>
    ${flaggedRows}
  </table>

  <h2 style="font-size:14px;margin:0 0 8px;">Everyone with money outstanding</h2>
  <table style="width:100%;border-collapse:collapse;">
    <tr><th style="${head}">Customer</th><th style="${head}text-align:right;">Invoices</th><th style="${head}text-align:right;">Owed</th><th style="${head}text-align:right;">Oldest</th><th style="${head}">Status</th></tr>
    ${owingRows}
  </table>
  ${more}
  ${link}

  <p style="font-size:11px;color:#999;margin:28px 0 0;border-top:1px solid #eaeaea;padding-top:12px;">
    Invoice totals and payment status come from the RingLogix reseller portal. Line items are not
    available from RingLogix, so this reports what is owed, not what it is for.
  </p>
</div>
</body></html>`;
}

/** Pull everything the report needs and assemble it. */
export async function generateReport(
  accounts: AccountSnapshot[],
  asOf = new Date(),
): Promise<InvoiceReport> {
  // Thirteen months back: a full year of monthly billing plus the invoice
  // just raised, so an old unpaid one cannot fall out of the window and
  // quietly stop being chased.
  const from = formatPortalDate(new Date(asOf.getFullYear(), asOf.getMonth() - 13, 1));
  const to = formatPortalDate(asOf);
  const invoices = await getInvoices({ from, to });
  return { ...buildReport(invoices, accounts, asOf), from, to };
}

import { withCache } from "./server-cache";
import { isFreshRequest } from "./ringlogix-fresh";
import { portalFetch, isPortalConfigured } from "./ringlogix-portal";

/**
 * Invoices, which it turns out we can have after all.
 *
 * The app said for a long time that RingLogix exposes no invoices. That was
 * true of everything it had looked at: the pbx/v1 API has no such object
 * (`reseller_client` is answered "Bad request. Unknown object."), and every
 * `/Billing/*` route the portal's own customer screen calls is 404 for our
 * reseller login.
 *
 * They are under `/Reports/` instead. Same portal, same session, a
 * controller nothing in this codebase had tried. 1,779 invoices for 2026
 * across 177 customers, with amounts, due dates and payment status - and
 * the open amount on each one reconciles against the balance the customer
 * list already showed, which is how we know this is the real billing
 * record and not a parallel estimate.
 *
 * What is NOT here: line items. The rows carry `subscriptions`, `calls`,
 * `taxes`, `adjustments` and `manual_charges` fields and every one of them
 * comes back zero; the detail endpoints that would fill them reject every
 * parameter shape tried, and `is_pdf_exists` is 0 on all 1,779 so there is
 * no stored PDF to fall back on. Totals and payment status per month, yes.
 * "What am I being charged for", no.
 */

/** The grid is a DataTables server-side source; these are its columns. */
const COLUMNS = ["InvoiceNo", "CustomerName", "Date", "DueDate", "AmountNet", "OpenAmount", "PaymentStatus"];

/**
 * 100 a page, and not one more.
 *
 * 500 is not a slower answer, it is a 500 from the server. Measured: 25 ok,
 * 100 ok, 500 error, 2000 error. So this pages rather than asking for the
 * lot - 1,779 invoices is 18 requests.
 */
const PAGE_SIZE = 100;

/**
 * Enough rounds for ~5,000 invoices. A bound rather than a budget: if the
 * portal ever answers a full page forever, this stops instead of looping.
 */
const MAX_PAGES = 50;

const CACHE_TTL = 10 * 60_000;

export interface PortalInvoice {
  /** The invoice number a customer would quote. */
  number: number;
  /** RingLogix domain id, the same key the rest of the app uses. */
  customerId: string;
  customer: string;
  /** All dates are mm/dd/yyyy, exactly as the portal writes them. */
  date: string;
  periodFrom: string;
  periodTo: string;
  dueDate: string;
  /** Invoiced. */
  net: number;
  /** Still outstanding on this invoice. 0 once it is paid. */
  open: number;
  /** Paid, Unpaid, Overdue, Partially Paid, Previous balance remaining, Do not pay. */
  status: string;
}

const money = (v: unknown) => Number(String(v ?? "").replace(/[^0-9.-]/g, "")) || 0;

/** mm/dd/yyyy -> a Date, or null for the blanks the portal leaves behind. */
export function parsePortalDate(s: string): Date | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(s ?? "").trim());
  if (!m) return null;
  const d = new Date(Number(m[3]), Number(m[1]) - 1, Number(m[2]));
  return Number.isNaN(d.getTime()) ? null : d;
}

export function formatPortalDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}/${p(d.getDate())}/${d.getFullYear()}`;
}

function requestBody(start: number, from: string, to: string): string {
  const b = new URLSearchParams({ draw: "1", start: String(start), length: String(PAGE_SIZE) });
  COLUMNS.forEach((c, i) => {
    b.append(`columns[${i}][data]`, c);
    b.append(`columns[${i}][name]`, "");
    b.append(`columns[${i}][searchable]`, "true");
    b.append(`columns[${i}][orderable]`, "true");
    b.append(`columns[${i}][search][value]`, "");
    b.append(`columns[${i}][search][regex]`, "false");
  });
  // Newest invoice first, so a page that stops short still has the rows
  // anybody is actually asking about.
  b.append("order[0][column]", "2");
  b.append("order[0][dir]", "desc");
  b.append("search[value]", "");
  b.append("search[regex]", "false");
  // The reseller id. The endpoint ignores a customer id here and answers
  // reseller-wide regardless, so filtering by customer happens below.
  b.append("i_customer", "277202");
  b.append("FromDate", from);
  b.append("ToDate", to);
  b.append("invoiceNo", "");
  return b.toString();
}

function toInvoice(d: Record<string, unknown>): PortalInvoice {
  return {
    number: Number(d.InvoiceNo) || 0,
    customerId: String(d.i_customer ?? ""),
    customer: String(d.CustomerName ?? "").trim(),
    date: String(d.Date ?? ""),
    periodFrom: String(d.PeriodFrom ?? ""),
    periodTo: String(d.PeriodTo ?? ""),
    dueDate: String(d.DueDate ?? ""),
    net: money(d.AmountNet),
    open: money(d.OpenAmount),
    status: String(d.PaymentStatus ?? "").trim(),
  };
}

async function fetchInvoicesRaw(from: string, to: string): Promise<PortalInvoice[]> {
  const out: PortalInvoice[] = [];
  let total = Infinity;

  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await portalFetch("/Reports/GetInvoiceListRecord", {
      method: "POST",
      body: requestBody(page * PAGE_SIZE, from, to),
      referer: "/Reports/Index",
    });

    const text = await res.text();
    // An expired session or a retired route answers with an HTML error page
    // rather than a status code worth trusting.
    if (!text.startsWith("{")) {
      throw new Error(`RingLogix portal invoices: expected JSON, got ${res.status} (${text.slice(0, 60).trim()})`);
    }

    const body = JSON.parse(text) as { recordsTotal?: number; data?: Record<string, unknown>[] };
    const rows = body.data ?? [];
    if (typeof body.recordsTotal === "number") total = body.recordsTotal;

    out.push(...rows.map(toInvoice));
    if (rows.length < PAGE_SIZE || out.length >= total) break;
  }

  return out;
}

/**
 * Every invoice the reseller has raised in the window, newest first.
 *
 * Dates are mm/dd/yyyy to match what the portal expects; the helpers above
 * build them. The default window is the last 13 months, which covers a full
 * year of monthly billing plus the one just raised.
 */
export function getInvoices(opts: { from?: string; to?: string } = {}): Promise<PortalInvoice[]> {
  if (!isPortalConfigured()) return Promise.resolve([]);

  const now = new Date();
  const to = opts.to ?? formatPortalDate(now);
  const from =
    opts.from ?? formatPortalDate(new Date(now.getFullYear(), now.getMonth() - 13, 1));

  return withCache(
    `rl:portal:invoices:${from}:${to}`,
    CACHE_TTL,
    () => fetchInvoicesRaw(from, to),
    isFreshRequest(),
  );
}

/** The same list, narrowed to one customer. */
export async function getCustomerInvoices(
  customerId: string,
  opts: { from?: string; to?: string } = {},
): Promise<PortalInvoice[]> {
  const all = await getInvoices(opts);
  return all.filter((i) => i.customerId === String(customerId));
}

export interface CustomerArrears {
  customerId: string;
  customer: string;
  /** Invoices with money still on them, newest first. */
  unpaid: PortalInvoice[];
  /** Everything still owed across those invoices. */
  owed: number;
  /** Days past the oldest unpaid invoice's due date. Negative = not due yet. */
  daysOverdue: number;
  /** The oldest unpaid invoice, which is the one that dates the arrears. */
  oldest: PortalInvoice | null;
}

/**
 * Who still owes money, worst first.
 *
 * Grouped by customer rather than listed by invoice, because the question
 * being asked is "who do I chase", and a customer four months behind is one
 * phone call, not four.
 */
export function arrearsByCustomer(invoices: PortalInvoice[], asOf = new Date()): CustomerArrears[] {
  const by = new Map<string, PortalInvoice[]>();

  for (const inv of invoices) {
    if (inv.open <= 0) continue;
    // The portal uses this status for accounts it does not bill. Counting
    // them as debt would put money in the total that nobody intends to
    // collect.
    if (/do not pay/i.test(inv.status)) continue;
    if (!by.has(inv.customerId)) by.set(inv.customerId, []);
    by.get(inv.customerId)!.push(inv);
  }

  const out: CustomerArrears[] = [];
  for (const [customerId, list] of by) {
    const dated = list
      .map((i) => ({ i, d: parsePortalDate(i.dueDate) }))
      .sort((a, b) => (a.d?.getTime() ?? 0) - (b.d?.getTime() ?? 0));

    const oldest = dated[0]?.i ?? null;
    const oldestDue = dated[0]?.d ?? null;

    out.push({
      customerId,
      customer: list[0].customer,
      unpaid: list.slice().sort((a, b) => b.number - a.number),
      owed: list.reduce((a, i) => a + i.open, 0),
      daysOverdue: oldestDue
        ? Math.floor((asOf.getTime() - oldestDue.getTime()) / 86_400_000)
        : 0,
      oldest,
    });
  }

  return out.sort((a, b) => b.daysOverdue - a.daysOverdue || b.owed - a.owed);
}

export interface ReceivablesBucket {
  label: string;
  /** Lower bound in days past due, inclusive. */
  fromDays: number;
  amount: number;
  count: number;
}

/**
 * What is owed, arranged by how long it has been owed.
 *
 * Aged off the due date rather than the invoice date, because a bill inside
 * its 20-day terms is not late and should not sit in the same bucket as one
 * from August. "Do not pay" invoices are excluded - the portal uses that
 * status for accounts that are not billed, and counting them as receivable
 * would inflate the total with money nobody is going to send.
 */
export function ageReceivables(invoices: PortalInvoice[], asOf = new Date()): ReceivablesBucket[] {
  const buckets: ReceivablesBucket[] = [
    { label: "Not yet due", fromDays: -Infinity, amount: 0, count: 0 },
    { label: "1-30 days", fromDays: 1, amount: 0, count: 0 },
    { label: "31-60 days", fromDays: 31, amount: 0, count: 0 },
    { label: "61-90 days", fromDays: 61, amount: 0, count: 0 },
    { label: "Over 90 days", fromDays: 91, amount: 0, count: 0 },
  ];

  for (const inv of invoices) {
    if (inv.open <= 0) continue;
    if (/do not pay/i.test(inv.status)) continue;

    const due = parsePortalDate(inv.dueDate);
    // No due date on file means we cannot age it; count it as current
    // rather than silently dropping money out of the total.
    const days = due ? Math.floor((asOf.getTime() - due.getTime()) / 86_400_000) : 0;

    const b =
      days <= 0 ? buckets[0] :
      days <= 30 ? buckets[1] :
      days <= 60 ? buckets[2] :
      days <= 90 ? buckets[3] :
      buckets[4];

    b.amount += inv.open;
    b.count += 1;
  }

  return buckets;
}

"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AlertCircle, ArrowUpDown, ChevronRight, RefreshCw, Search } from "lucide-react";
import LiveIndicator from "@/components/ui/LiveIndicator";
import { useLiveRefresh } from "@/lib/use-live-refresh";

/**
 * Who owes what, and for how long.
 *
 * The balances table above this says how much each customer owes. It does
 * not say since when, and that is the difference between a bill raised
 * last week and one from March. Aged off each invoice's due date, so an
 * account inside its twenty-day terms is not sitting in the same bucket as
 * one four months late.
 */

interface UnpaidInvoice {
  number: number;
  /** Raised on, mm/dd/yyyy as the portal writes it. */
  date: string;
  periodFrom: string;
  periodTo: string;
  dueDate: string;
  net: number;
  open: number;
  status: string;
}

interface Arrears {
  customerId: string;
  customer: string;
  owed: number;
  daysOverdue: number;
  /** Newest first — the route sorts them. */
  unpaid: UnpaidInvoice[];
  /** The invoice that dates the arrears. */
  oldest: UnpaidInvoice | null;
}

interface Bucket {
  label: string;
  amount: number;
  count: number;
}

const usd = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n || 0);

/** Buckets get louder the older they are. */
function bucketTone(label: string): string {
  if (/not yet/i.test(label)) return "bg-[#f0fdf4] text-[#15803d]";
  if (/1-30/.test(label)) return "bg-[#fafafa] text-[#666]";
  if (/31-60/.test(label)) return "bg-[#fff7e6] text-[#92400e]";
  return "bg-[#fef2f2] text-[#b91c1c]";
}

/**
 * The age filters, with the same boundaries the buckets above use.
 *
 * These select CUSTOMERS by their oldest unpaid invoice, where the cards
 * count INVOICES. A customer four months behind with a recent bill as well
 * appears once here and in two buckets up there, so the two will not add
 * up - which is why the cards are a summary and this is the working list,
 * and why the label says "oldest unpaid".
 */
const AGE_FILTERS: Array<{ key: string; label: string; test: (d: number) => boolean }> = [
  { key: "overdue", label: "Past due", test: (d) => d > 0 },
  { key: "any", label: "Any age", test: () => true },
  { key: "current", label: "Not yet due", test: (d) => d <= 0 },
  { key: "1-30", label: "1–30 days", test: (d) => d > 0 && d <= 30 },
  { key: "31-60", label: "31–60 days", test: (d) => d > 30 && d <= 60 },
  { key: "61-90", label: "61–90 days", test: (d) => d > 60 && d <= 90 },
  { key: "90+", label: "Over 90 days", test: (d) => d > 90 },
];

/**
 * Whether two age labels name the same range.
 *
 * Compared on a normalised label rather than on the text itself. This panel
 * writes its ranges with an en dash ("1–30 days") because that is correct
 * typography for a range; lib/ringlogix-invoices writes the same ranges with
 * a plain hyphen ("1-30 days"). Three of the five cards therefore matched no
 * filter at all and fell through to "any age", so clicking "31-60 days"
 * showed every customer and the card never lit up - which read as the card
 * being decorative rather than as it being wrong.
 */
const sameRange = (a: string, b: string) =>
  a.replace(/[\u2013\u2014]/g, "-").toLowerCase() ===
  b.replace(/[\u2013\u2014]/g, "-").toLowerCase();

export default function ReceivablesPanel({
  accounts = [],
}: {
  /** Balances the page already loaded, for the account status column. */
  accounts?: Array<{ id: string; status: string }>;
}) {
  const [state, setState] = useState<"loading" | "ok" | "error" | "forbidden">("loading");
  const [buckets, setBuckets] = useState<Bucket[]>([]);
  const [arrears, setArrears] = useState<Arrears[]>([]);
  const [error, setError] = useState("");

  const [age, setAge] = useState("overdue");
  const [status, setStatus] = useState("all");
  const [search, setSearch] = useState("");

  // Worst first: the longest-overdue account is the one to deal with.
  const [sortBy, setSortBy] = useState("Oldest unpaid");
  const [desc, setDesc] = useState(true);

  const sortOn = (col: string) => {
    if (col === sortBy) setDesc((d) => !d);
    else { setSortBy(col); setDesc(true); }
  };

  /**
   * Rows showing their individual invoices.
   *
   * `null` means nobody has clicked yet, and the default applies: a
   * customer who has missed more than one month is opened for you,
   * because "three unpaid invoices" is the thing you wanted to see and
   * making you click for it on every one of them is busywork.
   */
  const [open, setOpen] = useState<Set<string> | null>(null);

  /** Opened by default: anyone who has missed more than one month. */
  const defaultOpen = (rows: Arrears[]) =>
    new Set(rows.filter((a) => a.unpaid.length > 1).map((a) => a.customerId));

  const toggleRow = (id: string, rows: Arrears[]) =>
    setOpen((prev) => {
      const next = new Set(prev ?? defaultOpen(rows));
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const load = useCallback(async (fresh: boolean) => {
    try {
      const res = await fetch(`/api/ringlogix/invoices${fresh ? "?fresh=1" : ""}`);
      if (res.status === 403) { setState("forbidden"); return; }
      if (!res.ok) throw new Error(`Invoices unavailable (${res.status})`);
      const data = await res.json();
      setBuckets(Array.isArray(data.buckets) ? data.buckets : []);
      setArrears(Array.isArray(data.arrears) ? data.arrears : []);
      setState("ok");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load invoices");
      setState("error");
    }
  }, []);

  /**
   * Live, on a five-minute beat and deliberately not faster.
   *
   * One refresh of this panel is eighteen POSTs to the reseller portal -
   * 1,779 invoices at the hundred-a-page ceiling the portal enforces - so
   * a one-minute beat would be three hundred requests an hour per open
   * tab against a scraped human session.
   *
   * The poll does not bypass the server cache, which holds for ten
   * minutes: the beat is what notices a new pull, not what causes one.
   * The Refresh button does force a live pull, which is what you press
   * after taking a payment.
   */
  const liveState = useLiveRefresh({
    intervalMs: 300_000,
    freshOnPoll: false,
    onRefresh: load,
  });

  // See CustomerInvoices: deferred so the compiler lint does not see a
  // synchronous setState in an effect body.
  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => { if (!cancelled) void load(false); });
    return () => { cancelled = true; };
  }, [load]);

  if (state === "forbidden") return null;

  const statusOf = new Map(accounts.map((a) => [String(a.id), a.status]));
  const statuses = [...new Set(accounts.map((a) => a.status).filter(Boolean))].sort();

  const test = (AGE_FILTERS.find((f) => f.key === age) ?? AGE_FILTERS[1]).test;
  const q = search.trim().toLowerCase();

  const SORTS: Record<string, (a: Arrears) => number | string> = {
    Customer: (a) => a.customer.toLowerCase(),
    Status: (a) => statusOf.get(a.customerId) ?? "",
    Invoices: (a) => a.unpaid.length,
    Owed: (a) => a.owed,
    "Oldest unpaid": (a) => a.daysOverdue,
  };
  const key = SORTS[sortBy] ?? SORTS["Oldest unpaid"];

  const shown = arrears.filter((a) => {
    if (!test(a.daysOverdue)) return false;
    if (status !== "all" && (statusOf.get(a.customerId) ?? "") !== status) return false;
    if (q && !a.customer.toLowerCase().includes(q)) return false;
    return true;
  }).sort((a, b) => {
    const x = key(a), y = key(b);
    const cmp = typeof x === "string" || typeof y === "string"
      ? String(x).localeCompare(String(y))
      : (x as number) - (y as number);
    return desc ? -cmp : cmp;
  });

  const openRows = open ?? defaultOpen(shown);
  const allOpen = shown.length > 0 && shown.every((a) => openRows.has(a.customerId));

  const total = buckets.reduce((s, b) => s + b.amount, 0);
  const shownTotal = shown.reduce((s, a) => s + a.owed, 0);
  const filtered = age !== "overdue" || status !== "all" || q !== "";

  const field =
    "text-sm border border-[#eaeaea] rounded-lg px-3 py-1.5 outline-none focus:border-[#0070f3] transition-colors bg-white text-[#0a0a0a]";

  return (
    <div className="bg-white border border-[#eaeaea] rounded-xl mb-6">
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-4 border-b border-[#eaeaea]">
        <div>
          <p className="text-sm font-semibold text-[#0a0a0a]">Receivables</p>
          <p className="text-xs text-[#999] mt-0.5">
            Outstanding invoices, aged from their due date
          </p>
        </div>
        <div className="flex items-center gap-3">
          {state === "ok" && (
            <p className="text-sm text-[#666]">
              <span className="font-semibold text-[#0a0a0a]">{usd(total)}</span> across{" "}
              {arrears.length} customers
            </p>
          )}
          <LiveIndicator state={liveState} />
        </div>
      </div>

      {state === "loading" && (
        <div className="p-10 text-center">
          <RefreshCw className="w-5 h-5 animate-spin text-[#999] mx-auto mb-2" />
          <p className="text-sm text-[#666]">Loading invoices…</p>
        </div>
      )}

      {state === "error" && (
        <div className="p-6 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 text-[#b91c1c] mt-0.5 shrink-0" />
          <p className="text-sm text-[#b91c1c]">{error}</p>
        </div>
      )}

      {state === "ok" && (
        <div className="p-5">
          {/* Five across only once there is room for five. At the sm
              breakpoint a $20,101.84 at text-lg does not fit a fifth of
              640px, so the amount wrapped under its own label. */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 mb-5">
            {/* Clicking a card answers "which customers are these" by
                pointing the table at that age band. Clicking the selected
                one again goes back to the default. */}
            {buckets.map((b) => {
              const match = AGE_FILTERS.find((f) => sameRange(f.label, b.label));
              const key = match?.key ?? "any";
              const on = age === key;
              return (
                <button
                  key={b.label}
                  onClick={() => setAge(on ? "overdue" : key)}
                  aria-pressed={on}
                  title={`Show the customers whose oldest unpaid invoice is ${b.label.toLowerCase()}`}
                  className={`text-left rounded-lg px-4 py-3 transition-shadow ${bucketTone(b.label)} ${
                    on ? "ring-2 ring-[#0070f3]" : "hover:shadow-sm"
                  }`}
                >
                  <div className="text-[10px] font-semibold uppercase tracking-wider opacity-80">{b.label}</div>
                  <div className="text-lg font-semibold mt-1 leading-none">{usd(b.amount)}</div>
                  <div className="text-[11px] opacity-80 mt-1">
                    {b.count} invoice{b.count === 1 ? "" : "s"}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Said once, here, because the two halves of this panel count
              different things: the cards count invoices, the table counts
              customers by their oldest unpaid. A customer with an old bill
              and a recent one is in two cards and one row. */}
          <p className="text-xs text-[#999] mb-3">
            Click a card to see those customers. Cards count invoices; the table counts
            customers, by the age of their oldest unpaid invoice — so a customer with an old
            bill and a recent one is in two cards and one row.
          </p>

          <div className="flex flex-wrap items-center gap-2 mb-3">
            <select value={age} onChange={(e) => setAge(e.target.value)} className={field}>
              {AGE_FILTERS.map((f) => (
                <option key={f.key} value={f.key}>
                  {f.key === "overdue" ? "Past due (oldest unpaid)" : f.label}
                </option>
              ))}
            </select>

            {statuses.length > 1 && (
              <select value={status} onChange={(e) => setStatus(e.target.value)} className={field}>
                <option value="all">Any account status</option>
                {statuses.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            )}

            <div className="relative w-full sm:w-56 sm:ml-auto">
              <Search className="w-3.5 h-3.5 text-[#999] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search customers…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className={`${field} w-full pl-8`}
              />
            </div>

            {filtered && (
              <button
                onClick={() => { setAge("overdue"); setStatus("all"); setSearch(""); }}
                className="text-xs text-[#0070f3] hover:underline px-1"
              >
                Clear
              </button>
            )}
          </div>

          {shown.length === 0 ? (
            <p className="text-sm text-[#999]">
              {filtered ? "No customers match these filters." : "Nothing is past its due date."}
            </p>
          ) : (
            <>
              <div className="flex items-center justify-between mb-2">
                <p className="text-sm font-semibold text-[#0a0a0a]">
                  {shown.length} customer{shown.length === 1 ? "" : "s"} ·{" "}
                  <span className="font-normal text-[#666]">{usd(shownTotal)}</span>
                </p>
                <button
                  onClick={() =>
                    setOpen(allOpen ? new Set() : new Set(shown.map((a) => a.customerId)))
                  }
                  className="text-xs text-[#0070f3] hover:underline"
                >
                  {allOpen ? "Collapse all" : "Expand all"}
                </button>
              </div>
              <div className="overflow-x-auto border border-[#eaeaea] rounded-lg">
                <table className="w-full min-w-[640px] text-sm">
                  <thead>
                    <tr className="border-b border-[#eaeaea]">
                      {["Customer", "Status", "Invoices", "Owed", "Oldest unpaid"].map((h, i) => (
                        <th
                          key={h}
                          className={`px-3 py-2 text-[10px] font-semibold uppercase tracking-wider ${i >= 2 ? "text-right" : "text-left"}`}
                        >
                          <button
                            onClick={() => sortOn(h)}
                            title={`Sort by ${h.toLowerCase()}`}
                            className={`inline-flex items-center gap-1 hover:text-[#0a0a0a] transition-colors ${
                              sortBy === h ? "text-[#0a0a0a]" : "text-[#999]"
                            }`}
                          >
                            {h}
                            {sortBy === h && (
                              <ArrowUpDown className={`w-3 h-3 ${desc ? "" : "rotate-180"}`} />
                            )}
                          </button>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((a) => {
                      const expanded = openRows.has(a.customerId);
                      return (
                        <Fragment key={a.customerId}>
                          <tr className="border-b border-[#eaeaea]">
                            <td className="px-3 py-2">
                              <div className="flex items-center gap-1.5">
                                <button
                                  onClick={() => toggleRow(a.customerId, shown)}
                                  aria-expanded={expanded}
                                  title={expanded ? "Hide invoices" : "Show invoices"}
                                  className="p-0.5 rounded text-[#999] hover:text-[#0a0a0a] hover:bg-[#fafafa] transition-colors shrink-0"
                                >
                                  <ChevronRight
                                    className={`w-3.5 h-3.5 transition-transform ${expanded ? "rotate-90" : ""}`}
                                  />
                                </button>
                                <Link
                                  href={`/customers/${a.customerId}`}
                                  className="text-[#0070f3] hover:underline"
                                >
                                  {a.customer}
                                </Link>
                              </div>
                            </td>
                            <td className="px-3 py-2 text-xs text-[#666]">
                              {statusOf.get(a.customerId) ?? "—"}
                            </td>
                            {/* Two or more unpaid months is the thing worth
                                spotting without reading the row. */}
                            <td className="px-3 py-2 text-right">
                              <span
                                className={
                                  a.unpaid.length > 1
                                    ? "inline-block px-2 py-0.5 rounded bg-[#fef2f2] text-[#b91c1c] text-xs font-semibold"
                                    : "text-[#666]"
                                }
                              >
                                {a.unpaid.length}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-right font-semibold text-[#0a0a0a]">{usd(a.owed)}</td>
                            {/* The oldest invoice by number and date, not just
                                how long ago: "#419625, 02/01/2026" is what you
                                quote on the phone. */}
                            <td className="px-3 py-2 text-right whitespace-nowrap">
                              <div
                                className={`font-medium ${
                                  a.daysOverdue > 60 ? "text-[#b91c1c]" : a.daysOverdue > 0 ? "text-[#92400e]" : "text-[#999]"
                                }`}
                              >
                                {a.daysOverdue > 0 ? `${a.daysOverdue}d` : "not due"}
                              </div>
                              {a.oldest && (
                                <div className="text-[11px] text-[#999] font-mono">
                                  #{a.oldest.number} · {a.oldest.date}
                                </div>
                              )}
                            </td>
                          </tr>

                          {expanded && (
                            <tr className="border-b border-[#eaeaea] bg-[#fafafa]">
                              <td colSpan={5} className="px-3 py-3">
                                <table className="w-full min-w-[520px] text-xs">
                                  <thead>
                                    <tr>
                                      {["Invoice", "Raised", "Period", "Due", "Outstanding", "Status"].map((h, i) => (
                                        <th
                                          key={h}
                                          className={`pb-1.5 text-[10px] font-semibold text-[#999] uppercase tracking-wider ${i >= 4 ? "text-right" : "text-left"}`}
                                        >
                                          {h}
                                        </th>
                                      ))}
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {a.unpaid.map((inv) => (
                                      <tr key={inv.number}>
                                        <td className="py-1 font-mono text-[#0a0a0a]">#{inv.number}</td>
                                        <td className="py-1 text-[#666]">{inv.date}</td>
                                        <td className="py-1 text-[#999] whitespace-nowrap">
                                          {inv.periodFrom} – {inv.periodTo}
                                        </td>
                                        <td className="py-1 text-[#666]">{inv.dueDate}</td>
                                        <td className="py-1 text-right font-semibold text-[#b91c1c]">
                                          {usd(inv.open)}
                                        </td>
                                        <td className="py-1 text-right text-[#666]">{inv.status}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

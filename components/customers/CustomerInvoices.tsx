"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertCircle, ArrowUpDown, FileText, Search } from "lucide-react";
import LiveIndicator from "@/components/ui/LiveIndicator";
import { useLiveRefresh } from "@/lib/use-live-refresh";

/**
 * One customer's invoice history.
 *
 * Kept as its own component rather than folded into the customer page's
 * refresh machinery, because invoices move once a month. Polling them on
 * the page's minute beat would be a portal round trip a minute to watch a
 * number that changes on the first of the month.
 */

interface Invoice {
  number: number;
  date: string;
  periodFrom: string;
  periodTo: string;
  dueDate: string;
  net: number;
  open: number;
  status: string;
}

const usd = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n || 0);

/** The portal's statuses, coloured by whether they need attention. */
function statusTone(status: string): string {
  if (/paid/i.test(status) && !/partial/i.test(status)) return "bg-[#f0fdf4] text-[#15803d]";
  if (/overdue/i.test(status)) return "bg-[#fef2f2] text-[#b91c1c]";
  if (/unpaid|partial|remaining/i.test(status)) return "bg-[#fff7e6] text-[#92400e]";
  return "bg-[#fafafa] text-[#666]";
}

/** The year an invoice was raised, from the portal's mm/dd/yyyy. */
const yearOf = (date: string) => String(date ?? "").slice(6, 10);

/**
 * mm/dd/yyyy as a sortable number.
 *
 * Sorting these as strings puts 01/01/2026 before 12/01/2025, which is the
 * kind of wrong that looks right until somebody reads the year.
 */
const dateKey = (s: string) => {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(s ?? "").trim());
  return m ? Number(m[3] + m[1] + m[2]) : 0;
};

type Money = "all" | "outstanding" | "settled";

/** Each sortable column and what it sorts on. */
const SORTS: Record<string, (i: Invoice) => number | string> = {
  Invoice: (i) => i.number,
  Date: (i) => dateKey(i.date),
  Period: (i) => dateKey(i.periodFrom),
  Due: (i) => dateKey(i.dueDate),
  Amount: (i) => i.net,
  Outstanding: (i) => i.open,
  Status: (i) => i.status,
};
const COLUMNS = ["Invoice", "Date", "Period", "Due", "Amount", "Outstanding", "Status"];

export default function CustomerInvoices({ customerId }: { customerId: string }) {
  const [state, setState] = useState<"loading" | "ok" | "error" | "forbidden">("loading");
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [error, setError] = useState("");

  const [money, setMoney] = useState<Money>("all");
  const [year, setYear] = useState("all");
  const [status, setStatus] = useState("all");
  const [search, setSearch] = useState("");

  // Newest first by default: the invoice somebody is asking about is
  // almost always the last one.
  const [sortBy, setSortBy] = useState("Date");
  const [desc, setDesc] = useState(true);

  const sortOn = (col: string) => {
    if (col === sortBy) setDesc((d) => !d);
    else { setSortBy(col); setDesc(true); }
  };

  const load = useCallback(async (fresh: boolean) => {
    try {
      const res = await fetch(
        `/api/ringlogix/invoices?customer=${encodeURIComponent(customerId)}${fresh ? "&fresh=1" : ""}`,
      );
      if (res.status === 403) { setState("forbidden"); return; }
      if (!res.ok) throw new Error(`Invoices unavailable (${res.status})`);
      const data = await res.json();
      setInvoices(Array.isArray(data.invoices) ? data.invoices : []);
      setState("ok");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load invoices");
      setState("error");
    }
  }, [customerId]);

  // Five minutes, without bypassing the server cache - the same reasoning
  // as the receivables panel: one live pull is eighteen requests to a
  // scraped portal session, and the server's ten-minute cache is what
  // decides when that actually happens. Refresh forces one.
  const liveState = useLiveRefresh({
    intervalMs: 300_000,
    freshOnPoll: false,
    onRefresh: load,
  });

  // Deferred by a microtask rather than called straight out of the effect
  // body: load() sets state, and the React Compiler lint treats a
  // synchronous setState inside an effect as an error.
  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => { if (!cancelled) void load(false); });
    return () => { cancelled = true; };
  }, [load]);

  if (state === "forbidden") return null;

  if (state === "loading") {
    return <p className="text-sm text-fg-muted">Loading invoices...</p>;
  }

  if (state === "error") {
    return (
      <div className="bg-[#fef2f2] rounded-lg px-4 py-3 flex items-start gap-2">
        <AlertCircle className="w-3.5 h-3.5 text-[#b91c1c] mt-0.5 shrink-0" />
        <span className="text-[12.5px] text-[#b91c1c]">{error}</span>
      </div>
    );
  }

  if (invoices.length === 0) {
    return <p className="text-sm text-fg-muted">No invoices on file for this customer in the last 13 months.</p>;
  }

  // The years and statuses actually present, so the dropdowns never offer a
  // filter that would empty the table.
  const years = [...new Set(invoices.map((i) => yearOf(i.date)).filter(Boolean))].sort().reverse();
  const statuses = [...new Set(invoices.map((i) => i.status).filter(Boolean))].sort();

  const q = search.trim().toLowerCase();
  const key = SORTS[sortBy] ?? SORTS.Date;
  const shown = invoices.filter((i) => {
    if (money === "outstanding" && i.open <= 0) return false;
    if (money === "settled" && i.open > 0) return false;
    if (year !== "all" && yearOf(i.date) !== year) return false;
    if (status !== "all" && i.status !== status) return false;
    if (q && !String(i.number).includes(q) && !i.status.toLowerCase().includes(q)) return false;
    return true;
  }).sort((a, b) => {
    const x = key(a), y = key(b);
    const cmp = typeof x === "string" || typeof y === "string"
      ? String(x).localeCompare(String(y))
      : (x as number) - (y as number);
    return desc ? -cmp : cmp;
  });

  const filtered = money !== "all" || year !== "all" || status !== "all" || q !== "";

  // The totals follow the filter. A heading that said "still outstanding"
  // while the table showed one year would be answering a question nobody
  // asked.
  const owed = shown.reduce((s, i) => s + i.open, 0);
  const billed = shown.reduce((s, i) => s + i.net, 0);

  const chip = (active: boolean) =>
    `px-2.5 py-1 rounded-lg text-[12.5px] font-medium transition-colors border ${
      active
        ? "border-[#0070f3] text-[#0070f3] bg-[#eff6ff]"
        : "border-[#eaeaea] text-[#666] hover:bg-[#fafafa]"
    }`;

  const field =
    "text-sm border border-[#eaeaea] rounded-lg px-3 py-1.5 outline-none focus:border-[#0070f3] transition-colors bg-white text-[#0a0a0a]";

  return (
    <div>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-4">
        {[
          { label: filtered ? "Invoices shown" : "Invoices", value: String(shown.length) },
          { label: filtered ? "Billed (shown)" : "Billed (13 months)", value: usd(billed) },
          { label: "Still outstanding", value: usd(owed) },
        ].map((f) => (
          <div key={f.label} className="bg-[#fafafa] rounded-lg px-4 py-3">
            <div className="text-[11px] font-semibold text-fg-muted uppercase tracking-wider">{f.label}</div>
            <div className="text-sm font-medium text-[#0a0a0a] mt-1">{f.value}</div>
          </div>
        ))}
      </div>

      {/* Filters. An account that has been with us a few years builds up
          enough invoices that "did they ever not pay" stops being a
          question you can answer by looking. */}
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <LiveIndicator state={liveState} />
        <div className="flex items-center gap-1">
          {([
            ["all", "All"],
            ["outstanding", "Outstanding"],
            ["settled", "Settled"],
          ] as Array<[Money, string]>).map(([key, label]) => (
            <button key={key} onClick={() => setMoney(key)} className={chip(money === key)}>
              {label}
            </button>
          ))}
        </div>

        {years.length > 1 && (
          <select value={year} onChange={(e) => setYear(e.target.value)} className={field}>
            <option value="all">All years</option>
            {years.map((y) => (
              <option key={y} value={y}>{y}</option>
            ))}
          </select>
        )}

        {statuses.length > 1 && (
          <select value={status} onChange={(e) => setStatus(e.target.value)} className={field}>
            <option value="all">Any status</option>
            {statuses.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        )}

        <div className="relative w-full sm:w-48 sm:ml-auto">
          <Search className="w-3.5 h-3.5 text-fg-muted absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Invoice number…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className={`${field} w-full pl-8`}
          />
        </div>

        {filtered && (
          <button
            onClick={() => { setMoney("all"); setYear("all"); setStatus("all"); setSearch(""); }}
            className="text-[12.5px] text-[#0070f3] hover:underline px-1"
          >
            Clear
          </button>
        )}
      </div>

      {/* min-w, not just overflow-x-auto: a w-full table shrinks to its
          container instead of overflowing it, so on a phone these seven
          columns squeezed into illegible slivers rather than scrolling.
          Same width floor as the balances table on the billing page. */}
      <div className="overflow-x-auto border border-[#eaeaea] rounded-lg">
        <table className="w-full min-w-[720px] text-sm">
          <thead>
            <tr className="border-b border-[#eaeaea]">
              {COLUMNS.map((h, i) => (
                <th
                  key={h}
                  className={`px-3 py-2 text-[11px] font-semibold uppercase tracking-wider ${i >= 4 ? "text-right" : "text-left"}`}
                >
                  <button
                    onClick={() => sortOn(h)}
                    title={`Sort by ${h.toLowerCase()}`}
                    className={`inline-flex items-center gap-1 hover:text-[#0a0a0a] transition-colors ${
                      sortBy === h ? "text-[#0a0a0a]" : "text-fg-muted"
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
            {shown.length === 0 && (
              <tr>
                <td colSpan={7} className="px-3 py-6 text-center text-sm text-fg-muted">
                  No invoices match these filters.
                </td>
              </tr>
            )}
            {shown.map((inv) => (
              <tr key={inv.number} className="border-b border-[#eaeaea] last:border-0">
                <td className="px-3 py-2 font-mono text-sm text-fg">#{inv.number}</td>
                <td className="px-3 py-2 text-[#666]">{inv.date}</td>
                <td className="px-3 py-2 text-[12.5px] text-fg-muted whitespace-nowrap">
                  {inv.periodFrom} – {inv.periodTo}
                </td>
                <td className="px-3 py-2 text-[#666]">{inv.dueDate}</td>
                <td className="px-3 py-2 text-right font-medium text-[#0a0a0a]">{usd(inv.net)}</td>
                <td className={`px-3 py-2 text-right ${inv.open > 0 ? "font-semibold text-[#b91c1c]" : "text-fg-muted"}`}>
                  {inv.open > 0 ? usd(inv.open) : "—"}
                </td>
                <td className="px-3 py-2 text-right">
                  <span className={`inline-block px-2 py-0.5 rounded text-[11px] font-medium ${statusTone(inv.status)}`}>
                    {inv.status || "—"}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* What an invoice here does and does not tell you. Without this
          somebody opens one looking for the line items. */}
      <p className="text-[12.5px] text-fg-muted mt-3 flex items-start gap-1.5">
        <FileText className="w-3 h-3 mt-0.5 shrink-0" />
        <span>
          Totals and payment status come from the RingLogix reseller portal. RingLogix does not
          expose the line items behind an invoice, so there is no breakdown of what was charged
          and no PDF to download.
        </span>
      </p>
    </div>
  );
}

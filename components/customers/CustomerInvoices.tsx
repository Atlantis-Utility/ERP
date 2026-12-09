"use client";

import { useEffect, useState } from "react";
import { AlertCircle, FileText } from "lucide-react";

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

export default function CustomerInvoices({ customerId }: { customerId: string }) {
  const [state, setState] = useState<"loading" | "ok" | "error" | "forbidden">("loading");
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/ringlogix/invoices?customer=${encodeURIComponent(customerId)}`);
        if (res.status === 403) { if (!cancelled) setState("forbidden"); return; }
        if (!res.ok) throw new Error(`Invoices unavailable (${res.status})`);
        const data = await res.json();
        if (cancelled) return;
        setInvoices(Array.isArray(data.invoices) ? data.invoices : []);
        setState("ok");
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Could not load invoices");
        setState("error");
      }
    })();
    return () => { cancelled = true; };
  }, [customerId]);

  if (state === "forbidden") return null;

  if (state === "loading") {
    return <p className="text-sm text-[#999]">Loading invoices...</p>;
  }

  if (state === "error") {
    return (
      <div className="bg-[#fef2f2] rounded-lg px-4 py-3 flex items-start gap-2">
        <AlertCircle className="w-3.5 h-3.5 text-[#b91c1c] mt-0.5 shrink-0" />
        <span className="text-xs text-[#b91c1c]">{error}</span>
      </div>
    );
  }

  if (invoices.length === 0) {
    return <p className="text-sm text-[#999]">No invoices on file for this customer in the last 13 months.</p>;
  }

  const owed = invoices.reduce((s, i) => s + i.open, 0);
  const billed = invoices.reduce((s, i) => s + i.net, 0);

  return (
    <div>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-4">
        {[
          { label: "Invoices", value: String(invoices.length) },
          { label: "Billed (13 months)", value: usd(billed) },
          { label: "Still outstanding", value: usd(owed) },
        ].map((f) => (
          <div key={f.label} className="bg-[#fafafa] rounded-lg px-4 py-3">
            <div className="text-[10px] font-semibold text-[#999] uppercase tracking-wider">{f.label}</div>
            <div className="text-sm font-medium text-[#0a0a0a] mt-1">{f.value}</div>
          </div>
        ))}
      </div>

      <div className="overflow-x-auto border border-[#eaeaea] rounded-lg">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-[#eaeaea]">
              {["Invoice", "Date", "Period", "Due", "Amount", "Outstanding", "Status"].map((h, i) => (
                <th
                  key={h}
                  className={`px-3 py-2 text-[10px] font-semibold text-[#999] uppercase tracking-wider ${i >= 4 ? "text-right" : "text-left"}`}
                >
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {invoices.map((inv) => (
              <tr key={inv.number} className="border-b border-[#eaeaea] last:border-0">
                <td className="px-3 py-2 font-mono text-xs text-[#0a0a0a]">#{inv.number}</td>
                <td className="px-3 py-2 text-[#666]">{inv.date}</td>
                <td className="px-3 py-2 text-xs text-[#999] whitespace-nowrap">
                  {inv.periodFrom} – {inv.periodTo}
                </td>
                <td className="px-3 py-2 text-[#666]">{inv.dueDate}</td>
                <td className="px-3 py-2 text-right font-medium text-[#0a0a0a]">{usd(inv.net)}</td>
                <td className={`px-3 py-2 text-right ${inv.open > 0 ? "font-semibold text-[#b91c1c]" : "text-[#999]"}`}>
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
      <p className="text-xs text-[#999] mt-3 flex items-start gap-1.5">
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

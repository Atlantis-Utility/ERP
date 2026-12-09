"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AlertCircle, RefreshCw } from "lucide-react";

/**
 * Who owes what, and for how long.
 *
 * The balances table above this says how much each customer owes. It does
 * not say since when, and that is the difference between a bill raised
 * last week and one from March. Aged off each invoice's due date, so an
 * account inside its twenty-day terms is not sitting in the same bucket as
 * one four months late.
 */

interface Arrears {
  customerId: string;
  customer: string;
  owed: number;
  daysOverdue: number;
  unpaid: Array<{ number: number; dueDate: string; open: number; status: string }>;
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

export default function ReceivablesPanel() {
  const [state, setState] = useState<"loading" | "ok" | "error" | "forbidden">("loading");
  const [buckets, setBuckets] = useState<Bucket[]>([]);
  const [arrears, setArrears] = useState<Arrears[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/ringlogix/invoices");
        if (res.status === 403) { if (!cancelled) setState("forbidden"); return; }
        if (!res.ok) throw new Error(`Invoices unavailable (${res.status})`);
        const data = await res.json();
        if (cancelled) return;
        setBuckets(Array.isArray(data.buckets) ? data.buckets : []);
        setArrears(Array.isArray(data.arrears) ? data.arrears : []);
        setState("ok");
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Could not load invoices");
        setState("error");
      }
    })();
    return () => { cancelled = true; };
  }, []);

  if (state === "forbidden") return null;

  const overdue = arrears.filter((a) => a.daysOverdue > 0);
  const total = buckets.reduce((s, b) => s + b.amount, 0);

  return (
    <div className="bg-white border border-[#eaeaea] rounded-xl mb-6">
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-4 border-b border-[#eaeaea]">
        <div>
          <p className="text-sm font-semibold text-[#0a0a0a]">Receivables</p>
          <p className="text-xs text-[#999] mt-0.5">
            Outstanding invoices, aged from their due date
          </p>
        </div>
        {state === "ok" && (
          <p className="text-sm text-[#666]">
            <span className="font-semibold text-[#0a0a0a]">{usd(total)}</span> across{" "}
            {arrears.length} customers
          </p>
        )}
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
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 mb-5">
            {buckets.map((b) => (
              <div key={b.label} className={`rounded-lg px-4 py-3 ${bucketTone(b.label)}`}>
                <div className="text-[10px] font-semibold uppercase tracking-wider opacity-80">{b.label}</div>
                <div className="text-lg font-semibold mt-1 leading-none">{usd(b.amount)}</div>
                <div className="text-[11px] opacity-80 mt-1">
                  {b.count} invoice{b.count === 1 ? "" : "s"}
                </div>
              </div>
            ))}
          </div>

          {overdue.length === 0 ? (
            <p className="text-sm text-[#999]">Nothing is past its due date.</p>
          ) : (
            <>
              <p className="text-sm font-semibold text-[#0a0a0a] mb-2">
                Past due ({overdue.length})
              </p>
              <div className="overflow-x-auto border border-[#eaeaea] rounded-lg">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-[#eaeaea]">
                      {["Customer", "Invoices", "Owed", "Oldest"].map((h, i) => (
                        <th
                          key={h}
                          className={`px-3 py-2 text-[10px] font-semibold text-[#999] uppercase tracking-wider ${i >= 1 ? "text-right" : "text-left"}`}
                        >
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {overdue.map((a) => (
                      <tr key={a.customerId} className="border-b border-[#eaeaea] last:border-0">
                        <td className="px-3 py-2">
                          <Link
                            href={`/customers/${a.customerId}`}
                            className="text-[#0070f3] hover:underline"
                          >
                            {a.customer}
                          </Link>
                        </td>
                        <td className="px-3 py-2 text-right text-[#666]">{a.unpaid.length}</td>
                        <td className="px-3 py-2 text-right font-semibold text-[#0a0a0a]">{usd(a.owed)}</td>
                        <td
                          className={`px-3 py-2 text-right font-medium ${a.daysOverdue > 60 ? "text-[#b91c1c]" : "text-[#92400e]"}`}
                        >
                          {a.daysOverdue}d
                        </td>
                      </tr>
                    ))}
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

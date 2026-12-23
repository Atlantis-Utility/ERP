"use client";

import Link from "next/link";
import { Banknote } from "lucide-react";
import ChartPanel from "./ChartPanel";

export interface AgingRow {
  customer: string;
  owed: number;
  daysOverdue: number;
}

/** Age bands, oldest last. The order is the data's, not the reader's. */
const BANDS = [
  { key: "1", label: "1-30 days", lo: 1, hi: 30 },
  { key: "31", label: "31-60 days", lo: 31, hi: 60 },
  { key: "61", label: "61-90 days", lo: 61, hi: 90 },
  { key: "91", label: "Over 90 days", lo: 91, hi: Infinity },
];

function money(n: number): string {
  return n >= 10_000
    ? `$${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k`
    : `$${Math.round(n).toLocaleString("en-US")}`;
}

function full(n: number): string {
  return `$${Math.round(n).toLocaleString("en-US")}`;
}

/**
 * How much is owed, and how long it has been owed - the one question the
 * receivables figure on its own cannot answer.
 *
 * One hue, not four: the bars share a baseline, so length already carries
 * the comparison, and a second encoding would add noise rather than
 * meaning. Severity is in the order of the rows and in the figure beside
 * each one.
 */
export default function ReceivablesAging({
  rows,
  unavailable = false,
}: {
  rows: AgingRow[];
  /** The invoice reader failed - say so rather than draw an empty chart. */
  unavailable?: boolean;
}) {
  const bands = BANDS.map((b) => {
    const hit = rows.filter((r) => r.daysOverdue >= b.lo && r.daysOverdue <= b.hi);
    return { ...b, owed: hit.reduce((s, r) => s + r.owed, 0), count: hit.length };
  });
  const total = bands.reduce((s, b) => s + b.owed, 0);
  const max = Math.max(1, ...bands.map((b) => b.owed));

  const table = (
    <table className="w-full text-[12.5px]">
      <thead>
        <tr className="border-b border-line">
          <th className="text-left font-semibold text-fg-muted uppercase tracking-wider text-[11px] pb-2">Age</th>
          <th className="text-right font-semibold text-fg-muted uppercase tracking-wider text-[11px] pb-2">Customers</th>
          <th className="text-right font-semibold text-fg-muted uppercase tracking-wider text-[11px] pb-2">Owed</th>
        </tr>
      </thead>
      <tbody>
        {bands.map((b) => (
          <tr key={b.key} className="border-b border-line-soft last:border-0">
            <td className="py-2 text-fg">{b.label}</td>
            <td className="py-2 text-right tabular-nums text-fg-muted">{b.count}</td>
            <td className="py-2 text-right tabular-nums font-semibold text-fg">{full(b.owed)}</td>
          </tr>
        ))}
        <tr>
          <td className="pt-2 font-semibold text-fg">Total</td>
          <td className="pt-2 text-right tabular-nums text-fg-muted">{rows.length}</td>
          <td className="pt-2 text-right tabular-nums font-bold text-fg">{full(total)}</td>
        </tr>
      </tbody>
    </table>
  );

  return (
    <ChartPanel
      title="Receivables aging"
      subtitle="Past due, by how long"
      icon={<Banknote />}
      table={unavailable || total === 0 ? undefined : table}
      action={
        <Link href="/billing" className="btn btn-plain btn-sm">
          View all
        </Link>
      }
    >
      {unavailable ? (
        <p className="text-[13px] text-fg-muted py-8 text-center">
          Invoices are unavailable right now, so there is nothing to age.
        </p>
      ) : total === 0 ? (
        <p className="text-[13px] text-fg-muted py-8 text-center">Nothing is past due.</p>
      ) : (
        <>
          <p className="font-display text-[30px] font-bold leading-none text-fg tabular-nums">{money(total)}</p>
          <p className="text-[12px] text-fg-muted mt-1.5">
            past due across {rows.length} customer{rows.length === 1 ? "" : "s"}
          </p>

          <div className="mt-5 space-y-3">
            {bands.map((b) => (
              <div key={b.key}>
                <div className="flex items-baseline justify-between gap-3 mb-1.5">
                  <span className="text-[12.5px] text-fg-muted truncate">{b.label}</span>
                  <span className="text-[12.5px] font-semibold text-fg tabular-nums shrink-0">{money(b.owed)}</span>
                </div>
                {/* The track is the band's share of the widest band, so the
                    bars compare against each other rather than against the
                    panel, whose width changes with the layout. */}
                <div
                  className="h-2.5 rounded-full bg-fill overflow-hidden"
                  data-tip={`${b.label}: ${full(b.owed)} across ${b.count} customer${b.count === 1 ? "" : "s"}`}
                >
                  <div
                    className="h-full bg-brand rounded-r-[4px]"
                    style={{ width: `${Math.max(b.owed > 0 ? 2 : 0, (b.owed / max) * 100)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </ChartPanel>
  );
}

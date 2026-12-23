"use client";

import { useState, type ReactNode } from "react";
import { Table2, ChartNoAxesColumn } from "lucide-react";

/**
 * The shell every dashboard chart sits in: the panel header the rest of the
 * page uses, plus the chart/table switch.
 *
 * The switch is not a nicety. A colour difference that two readers in a
 * hundred can't see, a value that falls between axis ticks, a number
 * somebody wants to copy - the table answers all three, and it means no
 * figure on this page is reachable only by looking at a shape.
 */
export default function ChartPanel({
  title,
  subtitle,
  icon,
  tone = "bg-brand-tint text-brand-strong",
  action,
  table,
  children,
  className = "",
}: {
  title: string;
  subtitle?: string;
  icon: ReactNode;
  tone?: string;
  action?: ReactNode;
  /** The same figures as rows. Omitted, the switch isn't offered. */
  table?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const [view, setView] = useState<"chart" | "table">("chart");
  const showing = table ? view : "chart";

  return (
    <section className={`card rounded-[18px] flex flex-col overflow-hidden ${className}`}>
      <header className="h-14 px-5 flex items-center gap-2.5 border-b border-line-soft shrink-0">
        <span className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 [&>svg]:w-3.5 [&>svg]:h-3.5 ${tone}`}>
          {icon}
        </span>
        <div className="min-w-0">
          <p className="font-display text-[15px] font-bold text-fg leading-none truncate">{title}</p>
          {subtitle && <p className="text-[11.5px] text-fg-muted mt-1 leading-none truncate">{subtitle}</p>}
        </div>
        <div className="ml-auto flex items-center gap-1.5 shrink-0">
          {action}
          {table && (
            <div className="segmented">
              <button
                type="button"
                aria-pressed={showing === "chart"}
                onClick={() => setView("chart")}
                data-tip="Chart"
                aria-label="Show as a chart"
                className="segmented-item px-2"
              >
                <ChartNoAxesColumn className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                aria-pressed={showing === "table"}
                onClick={() => setView("table")}
                data-tip="Table"
                aria-label="Show as a table"
                className="segmented-item px-2"
              >
                <Table2 className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      </header>
      <div className="p-5 flex-1 min-h-0">{showing === "chart" ? children : table}</div>
    </section>
  );
}

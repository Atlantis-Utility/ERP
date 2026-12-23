"use client";

import Link from "next/link";
import { CalendarRange } from "lucide-react";
import ChartPanel from "./ChartPanel";

export interface DueItem {
  title: string;
  /** "YYYY-MM-DD", or empty where there is no date. */
  due: string;
  done: boolean;
}

function dayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * The week ahead as columns: what lands on which day, and what is already
 * late.
 *
 * Overdue work is deliberately not a column. It has no day on this axis -
 * it belongs to days that have gone - and squeezing it in at the left
 * would put a bar where a date should be and invite the reader to compare
 * a backlog with a Tuesday.
 */
export default function DueProfile({ items }: { items: DueItem[] }) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayKey = dayKey(today);

  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(today);
    d.setDate(d.getDate() + i);
    const key = dayKey(d);
    const hit = items.filter((t) => !t.done && t.due === key);
    return {
      key,
      label: d.toLocaleDateString("en-US", { weekday: "short" }),
      date: d.getDate(),
      count: hit.length,
      isToday: key === todayKey,
      titles: hit.map((t) => t.title),
    };
  });

  const overdue = items.filter((t) => !t.done && t.due && t.due < todayKey);
  const max = Math.max(1, ...days.map((d) => d.count));
  const week = days.reduce((s, d) => s + d.count, 0);

  const table = (
    <table className="w-full text-[12.5px]">
      <thead>
        <tr className="border-b border-line">
          <th className="text-left font-semibold text-fg-muted uppercase tracking-wider text-[11px] pb-2">Day</th>
          <th className="text-right font-semibold text-fg-muted uppercase tracking-wider text-[11px] pb-2">Due</th>
        </tr>
      </thead>
      <tbody>
        <tr className="border-b border-line-soft">
          <td className="py-2 text-fg">Already overdue</td>
          <td className="py-2 text-right tabular-nums font-semibold text-fg">{overdue.length}</td>
        </tr>
        {days.map((d) => (
          <tr key={d.key} className="border-b border-line-soft last:border-0">
            <td className="py-2 text-fg">
              {d.label} {d.date}
              {d.isToday ? " (today)" : ""}
            </td>
            <td className="py-2 text-right tabular-nums font-semibold text-fg">{d.count}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );

  return (
    <ChartPanel
      title="The week ahead"
      subtitle="Open work by the day it is due"
      icon={<CalendarRange />}
      tone="bg-tint-indigo text-ink-indigo"
      table={table}
      action={
        <Link href="/tasks" className="btn btn-plain btn-sm">
          View all
        </Link>
      }
    >
      <div className="flex items-baseline gap-4">
        <div>
          <p className="font-display text-[30px] font-bold leading-none text-fg tabular-nums">{week}</p>
          <p className="text-[12px] text-fg-muted mt-1.5">due in seven days</p>
        </div>
        {overdue.length > 0 && (
          <Link
            href="/tasks"
            className="badge badge-rose"
            data-tip={overdue
              .slice(0, 6)
              .map((t) => t.title)
              .join("\n")}
          >
            {overdue.length} overdue
          </Link>
        )}
      </div>

      <div className="mt-5 flex items-end gap-2 h-28">
        {days.map((d) => (
          <div key={d.key} className="flex-1 flex flex-col items-center justify-end gap-1.5 min-w-0 h-full">
            <span className="text-[11px] font-semibold text-fg tabular-nums leading-none">
              {d.count > 0 ? d.count : ""}
            </span>
            {/* Columns grow from one baseline; an empty day keeps a 2px
                stub so the axis still reads as seven days rather than
                four with gaps in it. */}
            <div
              className="w-full max-w-6 rounded-t-[4px] bg-ink-indigo transition-[height]"
              style={{ height: `${d.count === 0 ? 2 : Math.max(8, (d.count / max) * 100)}%` }}
              data-tip={
                d.count === 0
                  ? `${d.label} ${d.date}: nothing due`
                  : `${d.label} ${d.date}: ${d.titles.slice(0, 5).join("\n")}${d.titles.length > 5 ? `\n+${d.titles.length - 5} more` : ""}`
              }
            />
          </div>
        ))}
      </div>
      <div className="flex gap-2 mt-1.5 border-t border-line pt-1.5">
        {days.map((d) => (
          <span
            key={d.key}
            className={`flex-1 text-center text-[11px] leading-none truncate ${
              d.isToday ? "font-bold text-fg" : "text-fg-muted"
            }`}
          >
            {d.isToday ? "Today" : d.label}
          </span>
        ))}
      </div>
    </ChartPanel>
  );
}

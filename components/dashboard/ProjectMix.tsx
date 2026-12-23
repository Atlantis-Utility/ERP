"use client";

import Link from "next/link";
import { FolderKanban } from "lucide-react";
import ChartPanel from "./ChartPanel";

export interface MixProject {
  status: string;
}

/**
 * The order is fixed and does not follow the counts.
 *
 * Two reasons. A colour that moves when the data moves stops meaning
 * anything - "Overdue" has to be the same red every time the page loads.
 * And the adjacency is load-bearing: amber sits next to indigo because
 * amber beside green or beside rose is a pair deuteranopia cannot
 * separate. Ranking the rows would put those pairs together again.
 */
const PARTS = [
  { key: "on-hold", label: "On hold", fill: "bg-chart-hold" },
  { key: "active", label: "Active", fill: "bg-chart-active" },
  { key: "completed", label: "Completed", fill: "bg-chart-done" },
  { key: "overdue", label: "Overdue", fill: "bg-chart-late" },
];

/**
 * How the projects split, as one bar read beside its own figures.
 *
 * A thin bar rather than a donut: the figures are right there in the
 * rows, so printing them on the segments too would only repeat them, and
 * a bar compares lengths more exactly than a ring compares angles.
 */
export default function ProjectMix({ projects }: { projects: MixProject[] }) {
  const parts = PARTS.map((p) => ({
    ...p,
    count: projects.filter((x) => x.status === p.key).length,
  }));
  const total = parts.reduce((s, p) => s + p.count, 0);

  const table = (
    <table className="w-full text-[12.5px]">
      <thead>
        <tr className="border-b border-line">
          <th className="text-left font-semibold text-fg-muted uppercase tracking-wider text-[11px] pb-2">Status</th>
          <th className="text-right font-semibold text-fg-muted uppercase tracking-wider text-[11px] pb-2">Projects</th>
          <th className="text-right font-semibold text-fg-muted uppercase tracking-wider text-[11px] pb-2">Share</th>
        </tr>
      </thead>
      <tbody>
        {parts.map((p) => (
          <tr key={p.key} className="border-b border-line-soft last:border-0">
            <td className="py-2 text-fg">{p.label}</td>
            <td className="py-2 text-right tabular-nums font-semibold text-fg">{p.count}</td>
            <td className="py-2 text-right tabular-nums text-fg-muted">
              {total ? `${Math.round((p.count / total) * 100)}%` : "-"}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );

  return (
    <ChartPanel
      title="Project mix"
      subtitle="Where the work stands"
      icon={<FolderKanban />}
      tone="bg-tint-teal text-ink-teal"
      table={total === 0 ? undefined : table}
      action={
        <Link href="/projects" className="btn btn-plain btn-sm">
          View all
        </Link>
      }
    >
      {total === 0 ? (
        <p className="text-[13px] text-fg-muted py-8 text-center">No projects yet.</p>
      ) : (
        <>
          <p className="font-display text-[30px] font-bold leading-none text-fg tabular-nums">{total}</p>
          <p className="text-[12px] text-fg-muted mt-1.5">project{total === 1 ? "" : "s"} on the books</p>

          {/* gap-0.5 is the 2px of surface that separates the segments.
              Neighbours read apart because of the gap, not a stroke. */}
          <div className="flex gap-0.5 mt-5 h-2.5" role="img" aria-label={parts.map((p) => `${p.label} ${p.count}`).join(", ")}>
            {parts
              .filter((p) => p.count > 0)
              .map((p) => (
                <span
                  key={p.key}
                  className={`${p.fill} first:rounded-l-full last:rounded-r-full`}
                  style={{ width: `${(p.count / total) * 100}%` }}
                  data-tip={`${p.label}: ${p.count} of ${total}`}
                />
              ))}
          </div>

          <ul className="mt-4 space-y-2">
            {parts.map((p) => (
              <li key={p.key} className="flex items-center gap-2.5 text-[12.5px]">
                <span className={`w-2.5 h-2.5 rounded-sm shrink-0 ${p.fill}`} aria-hidden />
                <span className="text-fg-muted truncate">{p.label}</span>
                <span className="ml-auto font-semibold text-fg tabular-nums shrink-0">{p.count}</span>
                <span className="w-9 text-right text-fg-muted tabular-nums shrink-0">
                  {Math.round((p.count / total) * 100)}%
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </ChartPanel>
  );
}

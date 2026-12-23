import Link from "next/link";
import { ArrowRight, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

/**
 * One dashboard card: the same header the portal's dashboard uses
 * (../SMS, app/(dashboard)/page.tsx), so the two read as one product.
 *
 * The type scale is the portal's too: 15px display titles, 14px row
 * titles, 12.5px secondary lines, 11-12px for times and labels, and
 * nothing smaller.
 */
export default function Panel({
  title,
  icon: Icon,
  tone,
  href,
  hrefLabel = "View all",
  count,
  action,
  children,
  className = "",
  bodyClass = "",
}: {
  title: string;
  icon: LucideIcon;
  /** Tint and ink for the round icon, e.g. "bg-tint-blue text-ink-blue". */
  tone: string;
  href?: string;
  hrefLabel?: string;
  count?: number;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClass?: string;
}) {
  return (
    <section className={`card rounded-[18px] overflow-hidden flex flex-col ${className}`}>
      <header className="flex items-center justify-between gap-2 pl-5 pr-3 h-14 border-b border-line-soft shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 ${tone}`}>
            <Icon className="w-3.5 h-3.5" />
          </span>
          <h2 className="font-display text-[15px] font-bold tracking-[-0.02em] text-fg truncate">{title}</h2>
          {count !== undefined && count > 0 && <span className="badge badge-brand tabular-nums font-semibold">{count}</span>}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {action}
          {href && (
            <Link href={href} className="btn btn-plain btn-sm">
              {hrefLabel} <ArrowRight />
            </Link>
          )}
        </div>
      </header>
      <div className={`flex-1 ${bodyClass}`}>{children}</div>
    </section>
  );
}

/** The quiet line a panel shows when there is nothing to list. */
export function PanelEmpty({ icon: Icon, text, good = false }: { icon: LucideIcon; text: string; good?: boolean }) {
  return (
    <div className="px-5 py-8 text-center">
      <span
        className={`w-10 h-10 rounded-full flex items-center justify-center mx-auto mb-2.5 ${
          good ? "bg-tint-green text-ink-green" : "bg-surface-3 text-fg-muted"
        }`}
      >
        <Icon className="w-4.5 h-4.5" />
      </span>
      <p className="text-sm font-medium text-fg-muted">{text}</p>
    </div>
  );
}

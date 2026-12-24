"use client";

import Link from "next/link";
import { ArrowLeft, Building2 } from "lucide-react";
import type { ReactNode } from "react";
import CustomerLogo from "@/components/customers/CustomerLogo";

/**
 * The masthead on a customer's own page.
 *
 * Shaped like a company profile rather than a page header: a banner band,
 * then the logo in a circle breaking out of its bottom edge, then the name
 * and the facts that identify the account. The arrangement is doing a job -
 * on a page with ten tabs under it, you want to know whose page you are on
 * from the top inch, without reading.
 *
 * The banner is the two blurred corner lights only - the same device the
 * dashboard's focus card uses, so an unfamiliar page still reads as part of
 * this app. It briefly carried the customer's own logo as a watermark; most
 * of those logos are drawn on an opaque plate, so what showed up was a grey
 * rectangle rather than a mark, and it came out again. Anything that goes
 * back in here needs artwork with a real alpha channel.
 */
export default function CustomerProfileHeader({
  customerId,
  company,
  meta,
  badge,
  actions,
  stats,
  muted = false,
}: {
  customerId: string;
  company: string;
  /** Short facts under the name - domain, territory, where they are. */
  meta: string;
  /** The status pill. */
  badge?: ReactNode;
  /** Live indicator, export, edit - sits top right of the identity row. */
  actions?: ReactNode;
  /** Figures along the foot: numbers, extensions, balance. */
  stats?: { label: string; value: string; href?: string }[];
  /** Greyed logo, for an account that is no longer live. */
  muted?: boolean;
}) {
  return (
    <div className="card overflow-hidden mb-6">
      {/* ── Banner ─────────────────────────────────────────────────────── */}
      <div className="relative h-28 sm:h-36 bg-surface-3 overflow-hidden">
        <div className="absolute -left-20 -top-24 w-[420px] h-[420px] rounded-full bg-brand/30 blur-[90px]" />
        <div className="absolute left-1/3 -bottom-32 w-[360px] h-[360px] rounded-full bg-ink-amber/20 blur-[80px]" />
        <Link
          href="/customers"
          className="absolute left-4 top-4 inline-flex items-center gap-1.5 h-8 px-3 rounded-full bg-surface/75 backdrop-blur-sm border border-line text-sm font-medium text-fg-muted hover:text-fg hover:bg-surface transition-colors"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Customers
        </Link>
      </div>

      {/* ── Identity ───────────────────────────────────────────────────── */}
      {/* relative + z-10 because the banner above is positioned and this is
          not, so without it the banner paints over the overlapping logo and
          clips off its top half. */}
      <div className="relative z-10 px-5 sm:px-6 pb-5">
        {/* Only the logo breaks into the banner. An earlier version pulled the
            whole row up and the banner's bottom edge sliced the company name
            in half - the overlap has to be on the one element tall enough to
            survive it. */}
        <div className="flex items-end justify-between gap-4 -mt-[46px]">
          <CustomerLogo
            customerId={customerId}
            company={company}
            variant="mark"
            muted={muted}
            className="w-[84px] h-[84px] rounded-full ring-4 ring-surface shadow-sm"
            fallback={
              <div
                className={`w-[84px] h-[84px] rounded-full ring-4 ring-surface shadow-sm shrink-0 flex items-center justify-center ${
                  muted ? "bg-fill text-fg-muted" : "bg-brand-tint text-brand-strong"
                }`}
              >
                <Building2 className="w-8 h-8" />
              </div>
            }
          />

          {/* The row above is pulled up 46px so the logo can break into the
              banner, and the buttons ride up with it - they ended up two
              pixels under the banner's edge, reading as if they were stuck
              to it. The logo is the only thing that should overlap, so the
              buttons are pushed back down out of the overlap. */}
          {actions && (
            <div className="flex items-center gap-2 shrink-0 -mb-3">{actions}</div>
          )}
        </div>

        <div className="mt-6 min-w-0">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="font-display text-xl md:text-[26px] font-bold tracking-[-0.02em] text-fg truncate">
              {company}
            </h1>
            {badge}
          </div>
          <p className="text-sm text-fg-muted mt-1">{meta}</p>
        </div>

        {/* ── Figures ──────────────────────────────────────────────────── */}
        {stats && stats.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 mt-5 pt-4 border-t border-line-soft">
            {stats.map((s) => {
              const body = (
                <>
                  <span className="text-[15px] font-semibold text-fg tabular-nums">{s.value}</span>
                  <span className="text-[12px] text-fg-muted">{s.label}</span>
                </>
              );
              return s.href ? (
                <Link
                  key={s.label}
                  href={s.href}
                  className="inline-flex items-baseline gap-1.5 hover:text-brand-strong transition-colors"
                >
                  {body}
                </Link>
              ) : (
                <span key={s.label} className="inline-flex items-baseline gap-1.5">
                  {body}
                </span>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

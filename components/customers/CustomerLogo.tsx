"use client";

import { useState, type ReactNode } from "react";
import { customerLogoSrc, customerMarkSrc } from "@/lib/customer-logos";

/**
 * A customer's logo, or `fallback` when there isn't one (or it fails to load).
 *
 * Two shapes, because the logos are whatever shape the customer drew - wide
 * wordmarks, colour blocks, round seals - and putting those side by side
 * at their own proportions is what made the list look uneven:
 *
 * - "mark": a square icon, same size and corner as the initials tile it
 *   replaces, for rows in a list. Only customers whose mark still reads at
 *   that size have one; the rest keep their initials.
 * - "full": the whole logo on a white plate of fixed size, for the
 *   customer's own page, where it has room.
 */
export default function CustomerLogo({
  customerId,
  company,
  variant,
  className,
  fallback,
  muted = false,
}: {
  customerId: string;
  company: string;
  variant: "mark" | "full";
  /** Size, corner and padding of the tile, e.g. "w-9 h-9 rounded-[10px]". */
  className: string;
  fallback: ReactNode;
  /** Greyed, for an account that is no longer live. */
  muted?: boolean;
}) {
  const src = variant === "mark" ? customerMarkSrc(customerId) : customerLogoSrc(customerId);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  if (!src || failedSrc === src) return <>{fallback}</>;
  return (
    <span className={`logo-plate shrink-0 ${className} ${muted ? "grayscale opacity-60" : ""}`}>
      {/* eslint-disable-next-line @next/next/no-img-element -- a small bundled file; next/image's sizing would fight the contain box */}
      <img src={src} alt={`${company} logo`} loading="lazy" onError={() => setFailedSrc(src)} />
    </span>
  );
}

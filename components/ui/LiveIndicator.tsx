"use client";

import { RefreshCw, Pause, Play } from "lucide-react";
import type { LiveRefresh } from "@/lib/use-live-refresh";

/**
 * Says out loud what a polling page is doing.
 *
 * "Live" is a promise, and a silent one is worth nothing: if RingLogix
 * goes unreachable the label stops counting from a recent time and the
 * staleness becomes visible, instead of the table quietly ageing while
 * looking exactly as it did when it was right. That is the failure this
 * whole piece of work started from - a customer list that was a week old
 * and had no way to say so.
 *
 * The pause is here for the same reason: somebody reading a long list
 * does not want it reordering underneath them mid-scroll.
 */
export default function LiveIndicator({
  state,
  className = "",
}: {
  state: LiveRefresh;
  className?: string;
}) {
  const { live, refreshing, agoSec, toggle, refreshNow } = state;

  const ago =
    agoSec < 5 ? "just now" :
    agoSec < 60 ? `${agoSec}s ago` :
    agoSec < 3600 ? `${Math.floor(agoSec / 60)}m ago` :
    `${Math.floor(agoSec / 3600)}h ago`;

  // Four minutes behind means several missed ticks on any cadence this is
  // used at: something is wrong, and the label should stop looking
  // reassuring. Deliberately generous so the slow pages (device models
  // refresh every ten minutes) do not cry wolf.
  const stale = live && agoSec > 240;

  return (
    <div className={`flex items-center gap-1 border border-[#eaeaea] rounded-lg pl-2.5 pr-1 py-1 ${className}`}>
      <span
        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
          refreshing ? "bg-[#0070f3] animate-pulse" : live ? "bg-[#0070f3]" : "bg-[#ccc]"
        }`}
      />
      <span className={`text-[12.5px] whitespace-nowrap ${stale ? "text-[#b91c1c]" : "text-[#666]"}`}>
        {live ? (stale ? `Last update ${ago}` : `Live · ${ago}`) : `Paused · ${ago}`}
      </span>
      <button
        onClick={refreshNow}
        title="Refresh now"
        className="p-1.5 rounded-md text-[#666] hover:bg-[#fafafa] hover:text-[#0a0a0a] transition-colors"
      >
        <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
      </button>
      <button
        onClick={toggle}
        title={live ? "Pause live updates" : "Resume live updates"}
        className="p-1.5 rounded-md text-[#666] hover:bg-[#fafafa] hover:text-[#0a0a0a] transition-colors"
      >
        {live ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
      </button>
    </div>
  );
}

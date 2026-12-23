"use client";

import { useEffect, useState } from "react";
import { PhoneOutgoing } from "lucide-react";
import Panel from "@/components/dashboard/Panel";
import { supabase } from "@/lib/supabase/client";
import { useAuth } from "@/lib/auth-context";
import { subscribeChanges } from "@/lib/supabase/realtime";
import { CALL_OUTCOME_OPTIONS, CALL_OUTCOME_STYLES } from "@/lib/campaign-constants";

/**
 * What this person got through today, from the sheet rows they touched.
 *
 * A caller's own scoreboard: the count, and what came of the calls. Read
 * off campaign_leads by who last updated the row, which is what the sheet
 * stamps when an outcome is set, so it needs nothing new stored.
 */
export default function CallsToday() {
  const { authUser } = useAuth();
  const me = authUser?.accessEmployeeId ?? "";
  const [rows, setRows] = useState<{ outcome: string | null }[]>([]);
  const [state, setState] = useState<"loading" | "ok" | "failed">("loading");

  useEffect(() => {
    if (!me) return;
    let cancelled = false;
    const load = () => {
      const since = new Date();
      since.setHours(0, 0, 0, 0);
      supabase
        .from("campaign_leads")
        .select("call_outcome")
        .eq("updated_by", me)
        .gte("updated_at", since.toISOString())
        .then(({ data, error }) => {
          if (cancelled) return;
          if (error) {
            setState("failed");
            return;
          }
          setRows(((data ?? []) as { call_outcome: string | null }[]).map((r) => ({ outcome: r.call_outcome })));
          setState("ok");
        });
    };
    load();
    const stop = subscribeChanges("dashboard-calls-today", ["campaign_leads"], load);
    return () => {
      cancelled = true;
      stop();
    };
  }, [me]);

  const byOutcome = new Map<string, number>();
  for (const r of rows) {
    const key = r.outcome?.trim() || "No outcome yet";
    byOutcome.set(key, (byOutcome.get(key) ?? 0) + 1);
  }
  const ordered = [...byOutcome.entries()].sort((a, b) => b[1] - a[1]);
  const label = (value: string) => CALL_OUTCOME_OPTIONS.find((o) => o.value === value)?.label ?? value;

  // A panel whose only message is "nothing" is not worth the height. Once
  // the first row of the day is worked it appears and stays; while it is
  // loading it stays away too, so the page doesn't shuffle under the
  // reader a second after it settles.
  if (state !== "failed" && rows.length === 0) return null;

  return (
    <Panel title="Calls today" icon={PhoneOutgoing} tone="bg-tint-violet text-ink-violet" href="/leads/campaigns" hrefLabel="Call sheets">
      <div className="px-5 py-4 border-b border-line-soft">
        <p className="font-display text-[26px] font-bold tabular-nums leading-none text-fg">
          {rows.length.toLocaleString()}
        </p>
        <p className="text-[12px] text-fg-muted mt-1.5 font-medium">
          {rows.length === 1 ? "Row worked today" : "Rows worked today"}
        </p>
      </div>

      <div className="px-5 py-4">
        {state === "failed" ? (
          <p className="text-sm text-fg-muted text-center py-4">Couldn&apos;t load today&apos;s calls.</p>
        ) : (
          <div className="space-y-1.5">
            {ordered.map(([outcome, n]) => (
              <div key={outcome} className="flex items-center gap-2">
                <span
                  className={`flex-1 min-w-0 truncate text-[12px] font-medium px-2 py-1 rounded ${
                    CALL_OUTCOME_STYLES[outcome] ?? "bg-fill text-fg-muted"
                  }`}
                >
                  {label(outcome)}
                </span>
                <span className="text-sm font-semibold tabular-nums text-fg w-8 text-right">{n}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </Panel>
  );
}

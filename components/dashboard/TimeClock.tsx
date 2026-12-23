"use client";

import { useEffect, useState } from "react";
import { Clock, Loader2, Play, Square } from "lucide-react";
import Panel from "@/components/dashboard/Panel";
import { useAuth } from "@/lib/auth-context";
import { useEmployees } from "@/lib/db/employees";
import { hasPageAccess } from "@/lib/nav-pages";
import { getErrorMessage } from "@/lib/utils";
import { useToast } from "@/lib/toast";
import {
  useShifts,
  clockIn,
  clockOut,
  openShift,
  shiftSeconds,
  totalSeconds,
  formatDuration,
  startOfToday,
  startOfWeek,
  type Shift,
} from "@/lib/db/time-clock";

/**
 * Clocking in and out, for the person looking at it.
 *
 * The panel is the whole interaction: one button, what today adds up to,
 * and what the week adds up to. An administrator also sees who else is on
 * the clock right now, because "is anybody working?" is the question this
 * answers for them, and the full log is a page of its own.
 *
 * The running total ticks every second rather than on a refresh: a clock
 * that doesn't move is one people check twice to see whether it's broken.
 */
function timeOfDay(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

export default function TimeClock() {
  const { authUser } = useAuth();
  const employees = useEmployees();
  const { success, error: toastError } = useToast();
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const me = authUser?.accessEmployeeId ?? null;
  const isAdmin = authUser?.isAdmin ?? false;
  // An administrator watches the team; everybody else sees their own week.
  const { shifts, loading, error, reload } = useShifts({ from: startOfWeek() });

  const mine = shifts.filter((s) => s.employeeId === me);
  const current = openShift(shifts, me);
  const today = startOfToday().getTime();
  const todayShifts = mine.filter((s) => Date.parse(s.clockedIn) >= today);
  const onTheClock = shifts.filter((s) => !s.clockedOut && s.employeeId !== me);
  const nameFor = (id: string) => employees.find((e) => e.id === id)?.name ?? id;

  useEffect(() => {
    if (!current && onTheClock.length === 0) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [current, onTheClock.length]);

  async function toggle() {
    if (!me) return;
    setBusy(true);
    try {
      if (current) {
        const worked = formatDuration(shiftSeconds(current, now));
        await clockOut(current.id, { id: me, name: authUser?.displayName ?? "" });
        success(`Clocked out after ${worked}.`);
      } else {
        await clockIn(me);
        success("Clocked in.");
      }
      // Your own press, shown now rather than whenever the change feed
      // gets round to telling us about it.
      reload();
    } catch (err) {
      toastError(getErrorMessage(err, "Couldn't update the clock"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel
      title="Time clock"
      icon={Clock}
      tone="bg-tint-green text-ink-green"
      href={hasPageAccess("/time-clock", authUser?.access) ? "/time-clock" : undefined}
      hrefLabel="Timesheet"
    >
      <div>
        {error ? (
          <p className="px-5 py-6 text-sm text-ink-rose">{error}</p>
        ) : loading ? (
          <div className="flex items-center justify-center gap-2 py-10 text-sm text-fg-muted">
            <Loader2 className="w-4 h-4 animate-spin" /> Loading…
          </div>
        ) : (
          <>
            <div className="px-5 py-4">
              {/* The running total is the headline: it's what somebody opens
                  this panel to read. */}
              <p className="font-display text-[26px] font-bold tabular-nums leading-none text-fg">
                {formatDuration(totalSeconds(todayShifts, now))}
              </p>
              <p className="text-[12px] text-fg-muted mt-1.5 font-medium">
                {current ? `On since ${timeOfDay(current.clockedIn)} · ` : ""}Today ·{" "}
                {formatDuration(totalSeconds(mine, now))} this week
              </p>

              <button
                onClick={toggle}
                disabled={busy || !me}
                data-tip={me ? undefined : "Your sign-in isn't linked to an employee record"}
                className={`mt-4 w-full btn ${current ? "btn-danger-ghost bg-tint-rose" : "btn-primary"}`}
              >
                {busy ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : current ? (
                  <Square className="w-3.5 h-3.5" />
                ) : (
                  <Play className="w-3.5 h-3.5" />
                )}
                {current ? "Clock out" : "Clock in"}
              </button>
            </div>

            {todayShifts.length > 0 && (
              <div className="px-5 pb-3">
                <p className="text-[12px] font-semibold text-fg-muted mb-1.5">Today</p>
                {todayShifts.map((s: Shift) => (
                  <div key={s.id} className="flex items-center justify-between py-1 text-[13px]">
                    <span className="text-fg-muted">
                      {timeOfDay(s.clockedIn)} – {s.clockedOut ? timeOfDay(s.clockedOut) : "now"}
                    </span>
                    <span className="text-fg tabular-nums">{formatDuration(shiftSeconds(s, now))}</span>
                  </div>
                ))}
              </div>
            )}

            {/* Who else is working, for whoever is allowed to see it. */}
            {isAdmin && (
              <div className="px-5 pb-4 border-t border-line-soft pt-3">
                <p className="text-[12px] font-semibold text-fg-muted mb-1.5">
                  On the clock {onTheClock.length > 0 && `· ${onTheClock.length}`}
                </p>
                {onTheClock.length === 0 ? (
                  <p className="text-[13px] text-fg-muted">Nobody else is clocked in.</p>
                ) : (
                  onTheClock.map((s) => (
                    <div key={s.id} className="flex items-center justify-between py-1 text-[13px]">
                      <span className="text-fg-muted truncate">{nameFor(s.employeeId)}</span>
                      <span className="text-ink-green tabular-nums shrink-0">
                        {formatDuration(shiftSeconds(s, now))}
                      </span>
                    </div>
                  ))
                )}
              </div>
            )}
          </>
        )}
      </div>
    </Panel>
  );
}

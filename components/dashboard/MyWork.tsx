"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, CheckSquare, TicketCheck } from "lucide-react";
import { subscribeTasks } from "@/lib/db/tasks";
import { useUnifiedTickets } from "@/lib/tickets/useUnifiedTickets";
import { useVisibility } from "@/lib/visibility";
import type { KanbanCard } from "@/components/tasks/AddTaskDrawer";

/**
 * The tickets and tasks with this person's name on them.
 *
 * One panel rather than two, because for anybody who holds both these are
 * the same question: what am I supposed to be doing. Which halves appear
 * follows the pages they hold, so a ticket-only account gets tickets and
 * nothing about tasks.
 */
export default function MyWork({ tickets: withTickets, tasks: withTasks }: { tickets: boolean; tasks: boolean }) {
  const { isMine, seesAll, isMyTask } = useVisibility();
  const { tickets } = useUnifiedTickets();
  const [cards, setCards] = useState<KanbanCard[]>([]);

  useEffect(() => {
    if (!withTasks) return;
    return subscribeTasks(setCards);
  }, [withTasks]);

  // "Mine" by assignee name, the same rule the Tickets and Tasks pages use.
  // An administrator sees everything there, so they do here too.
  const myTickets = withTickets ? tickets.filter((t) => isMine([t.assigneeName])) : [];
  const openTickets = myTickets.filter((t) => t.status === "open" || t.status === "in-progress");
  const myTasks = withTasks
    ? cards.filter((c) => c.type !== "project" && c.column !== "done" && isMyTask(c))
    : [];

  // Soonest first, and anything with no date last: a list of work is read
  // top down and the thing due today belongs at the top.
  const nextTasks = [...myTasks]
    .sort((a, b) => (a.dueDate || "9999").localeCompare(b.dueDate || "9999"))
    .slice(0, 5);
  const nextTickets = [...openTickets]
    .sort((a, b) => (b.receivedAt || "").localeCompare(a.receivedAt || ""))
    .slice(0, 5);

  const nothing = (withTickets ? openTickets.length : 0) + (withTasks ? myTasks.length : 0) === 0;

  const due = (c: KanbanCard) => {
    if (c.dueDateTbd || !c.dueDate) return { label: "No date", badge: "badge-neutral" };
    const today = new Date().toISOString().slice(0, 10);
    if (c.dueDate < today) return { label: "Overdue", badge: "badge-rose" };
    if (c.dueDate === today) return { label: "Today", badge: "badge-amber" };
    return {
      label: new Date(`${c.dueDate}T12:00`).toLocaleDateString([], { month: "short", day: "numeric" }),
      badge: "badge-neutral",
    };
  };

  return (
    <div className="h-full flex flex-col">
      <div className="grid grid-cols-2 divide-x divide-line-soft border-b border-line-soft shrink-0">
        {withTickets && (
          <Link href="/tickets" className="px-5 py-3.5 hover:bg-surface-2 transition-colors">
            <p className="font-display text-[22px] font-bold tabular-nums leading-none text-fg">{openTickets.length}</p>
            <p className="text-[12px] font-medium text-fg-muted mt-1.5">{seesAll ? "Open tickets" : "My open tickets"}</p>
          </Link>
        )}
        {withTasks && (
          <Link href="/tasks" className="px-5 py-3.5 hover:bg-surface-2 transition-colors">
            <p className="font-display text-[22px] font-bold tabular-nums leading-none text-fg">{myTasks.length}</p>
            <p className="text-[12px] font-medium text-fg-muted mt-1.5">{seesAll ? "Open tasks" : "My open tasks"}</p>
          </Link>
        )}
      </div>

      {nothing ? (
        <div className="px-5 py-10 text-center">
          <span className="w-10 h-10 rounded-full bg-surface-3 text-fg-muted flex items-center justify-center mx-auto mb-2.5">
            <CheckSquare className="w-4.5 h-4.5" />
          </span>
          <p className="text-sm font-medium text-fg-muted">Nothing assigned to you</p>
        </div>
      ) : (
        <ul className="flex-1 min-h-0 overflow-y-auto divide-y divide-line-soft">
          {nextTickets.map((t) => (
            <li key={`ticket-${t.id}`}>
              <Link href={`/tickets/${t.id}`} className="flex items-center gap-3 px-5 py-3 hover:bg-surface-2 transition-colors">
                <span className="w-9 h-9 rounded-full bg-tint-blue text-ink-blue flex items-center justify-center shrink-0">
                  <TicketCheck className="w-4 h-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold text-fg truncate">{t.subject}</span>
                  <span className="block text-[12.5px] text-fg-muted truncate">
                    {t.fromName || t.from || "Ticket"}
                  </span>
                </span>
                <span className="badge badge-neutral shrink-0 capitalize">{t.status.replace("-", " ")}</span>
              </Link>
            </li>
          ))}
          {nextTasks.map((c) => {
            const d = due(c);
            return (
              <li key={`task-${c.id}`}>
                <Link
                  href={`/tasks?task=${encodeURIComponent(c.id)}`}
                  className="flex items-center gap-3 px-5 py-3 hover:bg-surface-2 transition-colors"
                >
                  <span className="w-9 h-9 rounded-full bg-tint-green text-ink-green flex items-center justify-center shrink-0">
                    <CheckSquare className="w-4 h-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold text-fg truncate">{c.title}</span>
                    <span className="block text-[12.5px] text-fg-muted truncate capitalize">Task · {c.column.replace("-", " ")}</span>
                  </span>
                  <span className={`badge ${d.badge} shrink-0`}>{d.label}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}

      <div className="px-3 py-2 border-t border-line-soft shrink-0">
        <Link href={withTickets ? "/tickets" : "/tasks"} className="btn btn-plain btn-sm">
          {withTickets ? "All tickets" : "All tasks"} <ArrowRight />
        </Link>
      </div>
    </div>
  );
}

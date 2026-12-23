"use client";

import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import { useSearchParams, useRouter } from "next/navigation";
import Header from "@/components/layout/Header";
import ExportMenu from "@/components/ui/ExportMenu";
import Tooltip from "@/components/ui/Tooltip";
import { getErrorMessage } from "@/lib/utils";
import PersonAvatar from "@/components/ui/PersonAvatar";
import {
  Plus,
  CalendarDays,
  LayoutGrid,
  Redo2,
  Search,
  Undo2,
  Clock,
  ExternalLink,
  CheckCircle2,
  CircleAlert,
  Circle,
  CircleCheck,
  GripVertical,
  Video,
  FolderKanban,
  Flag,
  LifeBuoy,
} from "lucide-react";
import AddTaskDrawer, { type KanbanCard, type KanbanColumn } from "@/components/tasks/AddTaskDrawer";
import AddMeetingDrawer from "@/components/tasks/AddMeetingDrawer";
import { subscribeTasks, addTask, updateTask, removeTask } from "@/lib/db/tasks";
import { subscribeProjects, updateProject } from "@/lib/db/projects";
import { useVisibility } from "@/lib/visibility";
import { useToast } from "@/lib/toast";
import { useCurrentEmployeeId } from "@/lib/hooks/use-current-employee-id";
import { upsertTicket, upsertManualTicket, type TicketStatus } from "@/lib/db/tickets";
import type { Project } from "@/lib/mock-projects";
import { useUnifiedTickets } from "@/lib/tickets/useUnifiedTickets";
import { addNotification, isTicketUnread } from "@/lib/notifications";
import TaskDetailDrawer from "@/components/tasks/TaskDetailDrawer";
import { PHASE_DEFS } from "@/components/projects/ProjectPhases";

/* ─── constants ─────────────────────────────────────────────────────── */

// "done" is intentionally excluded: completed items live in the Completed tab, not the board.
// The portal's board (../SMS, app/(dashboard)/tasks/page.tsx): the column
// name is a tinted pill, not a dot and a label.
const COLUMNS: { id: KanbanColumn; label: string; tone: string }[] = [
  { id: "backlog", label: "Backlog", tone: "bg-fill-strong text-fg" },
  { id: "in-progress", label: "In progress", tone: "bg-brand-tint text-brand-strong" },
  { id: "review", label: "Review", tone: "bg-tint-amber text-ink-amber" },
];

// Ticket status <-> board column. Both directions live here so a ticket card
// and its ticket can't drift apart.
const TICKET_STATUS_TO_COL: Record<TicketStatus, KanbanColumn> = {
  open: "backlog",
  "in-progress": "in-progress",
  resolved: "done",
  closed: "done",
};

// Not a clean inverse: the board's "review" column has no ticket equivalent,
// and "done" maps to resolved rather than closed on purpose, closing a ticket
// fires the customer review-request email, which dragging a card should not do.
const COL_TO_TICKET_STATUS: Record<KanbanColumn, TicketStatus> = {
  backlog: "open",
  "in-progress": "in-progress",
  review: "in-progress",
  done: "resolved",
};

const PLATFORM_CONFIG: Record<string, { label: string; color: string; bg: string; letter: string }> = {
  zoom: { label: "Zoom", color: "#2D8CFF", bg: "#eff6ff", letter: "Z" },
  meet: { label: "Google Meet", color: "#34A853", bg: "#f0fdf4", letter: "G" },
  teams: { label: "Teams", color: "#5c5fc9", bg: "#f0f0f9", letter: "T" },
  webex: { label: "Webex", color: "#00BEF3", bg: "#ecfeff", letter: "W" },
  "in-person": { label: "In Person", color: "#b45309", bg: "#fffbeb", letter: "📍" },
};

const PRIORITY: Record<string, { label: string; className: string }> = {
  high: { label: "High", className: "bg-tint-rose text-ink-rose" },
  medium: { label: "Medium", className: "bg-tint-amber text-ink-amber" },
  low: { label: "Low", className: "bg-fill-strong text-fg-muted" },
};

const TYPE_BADGE: Record<string, string> = {
  task: "bg-fill text-fg-muted",
  meeting: "bg-tint-blue text-ink-blue",
  project: "bg-tint-green text-ink-green",
  ticket: "bg-tint-amber text-ink-amber",
};

/* ─── helpers ────────────────────────────────────────────────────────── */

function todayString() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function formatTime(timeStr: string): string {
  const [h, m] = timeStr.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`;
}

// Mirrors the phase bucketing in ProjectPhases.tsx, reads the same localStorage
// entry so the "Follow Up" tab reflects the phases shown on the project page.
function getCurrentPhaseId(project: Project): string | null {
  let phases: Record<string, { status: string }> | null = null;
  try {
    const stored = localStorage.getItem(`project_phases_${project.id}`);
    if (stored) phases = JSON.parse(stored);
  } catch {}

  if (phases) {
    const active = PHASE_DEFS.find((d) => (phases![d.id]?.status ?? "not-started") !== "completed");
    return active ? active.id : null;
  }

  const total = PHASE_DEFS.length;
  const active = PHASE_DEFS.find((d, i) => project.progress < ((i + 1) / total) * 100);
  return active ? active.id : null;
}

/* ─── sub-components ─────────────────────────────────────────────────── */

function PlatformBadge({ platform }: { platform: string }) {
  const cfg = PLATFORM_CONFIG[platform];
  if (!cfg) return null;
  return (
    <span
      className="inline-flex items-center gap-1 text-[11px] font-semibold px-1.5 py-0.5 rounded-full"
      style={{ backgroundColor: cfg.bg, color: cfg.color }}
    >
      <span
        className="w-3.5 h-3.5 rounded-full text-white flex items-center justify-center text-[11px] font-bold shrink-0"
        style={{ backgroundColor: cfg.color }}
      >
        {cfg.letter === "📍" ? "📍" : cfg.letter}
      </span>
      {cfg.label}
    </span>
  );
}

/**
 * One card on the board, laid out like the portal's (../SMS,
 * app/(dashboard)/tasks/page.tsx): a grip, the title, then a hairline and a
 * footer that answers "when" on the left and "who" on the right.
 *
 * The ERP's board carries four kinds of card, not one - tasks, meetings,
 * projects and tickets - so the type badge, the progress bar and the
 * meeting row have no counterpart over there. They sit between the title
 * and the hairline, in the portal's chips rather than their own styles.
 */
function dueLabel(card: KanbanCard, today: string): { text: string; tone: "done" | "none" | "late" | "set" } {
  if (card.column === "done") return { text: "Completed", tone: "done" };
  const raw = card.type === "meeting" && card.meetingDate ? card.meetingDate : card.dueDate;
  if (card.dueDateTbd || !raw) return { text: "No date", tone: "none" };
  const due = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T00:00:00`) : new Date(raw);
  if (Number.isNaN(due.getTime())) return { text: raw, tone: "set" };
  const short = due.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  if (raw < today) return { text: `Overdue \u00b7 ${short}`, tone: "late" };
  if (raw === today) return { text: "Today", tone: "set" };
  return { text: due.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }), tone: "set" };
}

function Card({
  card,
  onDragStart,
  onDragEnd,
  isDragging,
  isReadOnly = false,
  onClick,
  onToggleDone,
}: {
  card: KanbanCard;
  onDragStart: (e: React.DragEvent<HTMLDivElement>) => void;
  onDragEnd: () => void;
  isDragging: boolean;
  isReadOnly?: boolean;
  onClick?: () => void;
  /** Given, the card's leading glyph becomes a tick that finishes it. */
  onToggleDone?: () => void;
}) {
  const TODAY = todayString();
  const due = dueLabel(card, TODAY);
  const done = card.column === "done";
  const priority = PRIORITY[card.priority] ?? PRIORITY.low;
  const ticketId = card.id.startsWith("ticket-") ? card.id.slice("ticket-".length) : null;
  const isNewTicket = ticketId !== null && isTicketUnread(ticketId);

  return (
    <div
      draggable={!isReadOnly}
      onDragStart={isReadOnly ? undefined : onDragStart}
      onDragEnd={isReadOnly ? undefined : onDragEnd}
      className={`group relative bg-surface border border-line rounded-[14px] shadow-xs transition-[box-shadow,border-color,opacity] select-none hover:shadow-sm hover:border-line-strong ${
        isDragging ? "opacity-40" : ""
      }`}
    >
      {/* The tick sits over the grip rather than beside it: a card's left
          edge is where the eye already goes, and an extra control in the
          row would push the title along on every card to serve a click
          most cards never get. The grip fades out as the tick fades in. */}
      {onToggleDone && (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onToggleDone(); }}
          data-tip={done ? "Reopen" : "Mark as done"}
          aria-label={done ? "Reopen this card" : "Mark this card as done"}
          aria-pressed={done}
          className={`absolute left-3.5 top-[18px] z-10 w-4 h-4 flex items-center justify-center rounded-full transition-opacity ${
            done ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
          }`}
        >
          {done
            ? <CircleCheck className="w-4 h-4 text-surface fill-ink-green" />
            : <Circle className="w-4 h-4 text-fg-muted hover:text-ink-green" />}
        </button>
      )}
      <button
        type="button"
        onClick={onClick}
        className={`w-full text-left px-3.5 pt-3.5 pb-3 flex gap-2.5 ${
          onClick ? "cursor-pointer" : isReadOnly ? "cursor-default" : "cursor-grab active:cursor-grabbing"
        }`}
      >
        {done ? (
          // The tick above draws the mark; this only holds its place.
          <span className="w-4 h-4 mt-0.5 shrink-0" aria-hidden />
        ) : (
          <GripVertical
            className={`w-4 h-4 mt-0.5 shrink-0 text-fg-subtle transition-opacity ${
              onToggleDone ? "group-hover:opacity-0" : "group-hover:text-fg-muted"
            } ${isReadOnly ? "" : "cursor-grab"}`}
            aria-hidden
          />
        )}

        <span className={`min-w-0 flex-1 ${done ? "opacity-60" : ""}`}>
          <span className={`block text-[14.5px] font-bold leading-snug text-fg ${done ? "line-through decoration-fg-subtle" : ""}`}>
            {card.title}
          </span>

          {card.description && (
            <span className="text-[12.5px] text-fg-muted mt-1 line-clamp-2 break-words">{card.description}</span>
          )}

          {/* A project carries how far along it is. */}
          {card.type === "project" && card.progress !== undefined && (
            <span className="block mt-2.5">
              <span className="block text-[11.5px] text-fg-muted mb-1">{card.progress}% complete</span>
              <span className="block h-1 bg-fill rounded-full overflow-hidden">
                <span
                  className={`block h-full rounded-full ${done ? "bg-ink-green" : "bg-brand"}`}
                  style={{ width: `${card.progress}%` }}
                />
              </span>
            </span>
          )}

          {/* A meeting carries where and when. */}
          {card.type === "meeting" && card.platform && (
            <span className="flex items-center gap-1.5 flex-wrap mt-2.5">
              <PlatformBadge platform={card.platform} />
              {card.meetingTime && (
                <span className="text-[11.5px] text-fg-muted">
                  {formatTime(card.meetingTime)} \u00b7 {card.duration}min
                </span>
              )}
            </span>
          )}

          <span className="flex flex-wrap items-center gap-1.5 mt-2.5">
            <span className={`inline-flex items-center h-6 px-2.5 rounded-full text-[12px] font-semibold ${TYPE_BADGE[card.type] ?? TYPE_BADGE.task}`}>
              {card.type}
            </span>
            {isNewTicket && (
              <span className="inline-flex items-center h-6 px-2.5 rounded-full text-[12px] font-semibold bg-tint-green text-ink-green">New</span>
            )}
            {card.tags.slice(0, 3).map((tag) => (
              <span key={tag} className="inline-flex items-center h-6 px-2.5 rounded-full border border-line text-[12px] font-semibold text-fg">
                {tag}
              </span>
            ))}
            {card.tags.length > 3 && <span className="text-[11px] text-fg-muted">+{card.tags.length - 3}</span>}
            {!done && (
              <span className={`inline-flex items-center h-6 px-2 rounded-md text-[12px] font-semibold ${priority.className}`}>
                {priority.label}
              </span>
            )}
          </span>
        </span>
      </button>

      <div className={`mx-3.5 border-t border-line-soft py-2.5 flex items-center gap-2.5 ${done ? "opacity-60" : ""}`}>
        <span
          className={`inline-flex items-center gap-1.5 text-[12.5px] ${
            due.tone === "late" ? "text-ink-rose font-semibold"
            : due.tone === "set" ? "text-fg font-semibold"
            : "text-fg-muted"
          }`}
        >
          {due.tone === "late" && <CircleAlert className="w-3.5 h-3.5 text-surface fill-ink-rose" />}
          {due.tone === "set" && <CalendarDays className="w-3.5 h-3.5 text-fg-muted" />}
          {due.tone === "none" && <Clock className="w-3.5 h-3.5 text-fg-muted" />}
          {due.text}
        </span>

        {card.type === "meeting" && card.meetingUrl && (
          <a
            href={card.meetingUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            className="inline-flex items-center gap-0.5 text-[12.5px] font-semibold text-brand-strong hover:underline shrink-0"
          >
            Join <ExternalLink className="w-3 h-3" />
          </a>
        )}
        {card.type === "project" && card.projectId && (
          <Link
            href={`/projects/${card.projectId}`}
            onClick={(e) => e.stopPropagation()}
            className="text-fg-muted hover:text-brand-strong"
            data-tip="Open the project"
            aria-label="Open the project"
          >
            <FolderKanban className="w-3.5 h-3.5" />
          </Link>
        )}
        {card.type === "ticket" && card.ticketId && (
          <Link
            href={`/tickets/${card.ticketId}`}
            onClick={(e) => e.stopPropagation()}
            className="text-fg-muted hover:text-brand-strong"
            data-tip="Open the ticket"
            aria-label="Open the ticket"
          >
            <LifeBuoy className="w-3.5 h-3.5" />
          </Link>
        )}

        {card.assignees.length > 0 && (
          <span className="ml-auto flex items-center -space-x-1 shrink-0">
            {card.assignees.slice(0, 3).map((name) => (
              <PersonAvatar key={name} name={name} size="xs" className="ring-2 ring-surface" />
            ))}
            {card.assignees.length > 3 && (
              // The rest by name, rather than a count you can't resolve.
              <Tooltip label={card.assignees.slice(3)}>
                <span className="w-5 h-5 rounded-full bg-fill-strong ring-2 ring-surface flex items-center justify-center">
                  <span className="text-[11px] text-fg-muted font-semibold">+{card.assignees.length - 3}</span>
                </span>
              </Tooltip>
            )}
          </span>
        )}
      </div>
    </div>
  );
}

/* ─── main page ──────────────────────────────────────────────────────── */

type View = "board" | "completed" | "followup";
type Filter = "all" | "task" | "meeting" | "project" | "high" | "mine";

const VIEW_CONFIG: Record<View, { label: string; icon: typeof LayoutGrid }> = {
  board: { label: "Board", icon: LayoutGrid },
  completed: { label: "Completed", icon: CheckCircle2 },
  followup: { label: "Follow Up", icon: Flag },
};

export default function TasksPage() {
  const TODAY = todayString();
  const searchParams = useSearchParams();
  const router = useRouter();

  const [cards, setCards] = useState<KanbanCard[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const { tickets } = useUnifiedTickets();
  const { ownsProject, myName, seesAll, canSeeTask, canEditTask } = useVisibility();
  const myEmployeeId = useCurrentEmployeeId();
  const notifiedDeadlines = useRef<Set<string>>(new Set());
  const [view, setView] = useState<View>("board");
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [taskDrawerOpen, setTaskDrawerOpen] = useState(false);
  const [meetingDrawerOpen, setMeetingDrawerOpen] = useState(false);
  const [defaultCol, setDefaultCol] = useState<KanbanColumn | undefined>();
  const [draggingId, setDraggingId] = useState<string | null>(null);
  // A move the database refuses is an event, so it's a toast: it used to go
  // to the console only, and the card slid back with no explanation.
  const { error: setMoveError } = useToast();
  const [dragOverCol, setDragOverCol] = useState<KanbanColumn | null>(null);
  const [selectedCard, setSelectedCard] = useState<KanbanCard | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);

  const todayStr = TODAY;

  const [, forceNotifTick] = useState(0);

  // Re-render ticket-derived cards' "New" tag live as tickets get opened/marked read
  useEffect(() => {
    function onNotif() {
      forceNotifTick((n) => n + 1);
    }
    window.addEventListener("app-notification", onNotif);
    return () => window.removeEventListener("app-notification", onNotif);
  }, []);

  useEffect(() => {
    try {
      const c = localStorage.getItem("sc:tasks");
      if (c) setCards(JSON.parse(c));
    } catch {}
    const unsub = subscribeTasks((cards) => {
      setCards(cards);
      try {
        localStorage.setItem("sc:tasks", JSON.stringify(cards));
      } catch {}
    });
    return unsub;
  }, []);

  // Deep link from the navbar's global search (?task=<id>): open that card's
  // detail drawer once it's actually present in the loaded set, then clean the URL.
  useEffect(() => {
    const taskId = searchParams.get("task");
    if (!taskId) return;
    // Deep links respect visibility too, so pasting a card id doesn't open
    // someone else's task.
    const card = cards.find((c) => c.id === taskId && canSeeTask(c));
    if (card) {
      setSelectedCard(card);
      setDetailOpen(true);
      router.replace("/tasks");
    }
  }, [cards, searchParams, router, canSeeTask]);

  useEffect(() => {
    // projects already cached by projects/page.tsx under "sc:projects"
    try {
      const c = localStorage.getItem("sc:projects");
      if (c) setProjects(JSON.parse(c));
    } catch {}
    const unsub = subscribeProjects((ps) => {
      setProjects(ps);
      try {
        localStorage.setItem("sc:projects", JSON.stringify(ps));
      } catch {}
    });
    return unsub;
  }, []);

  // Deadline notifications: fires once per project per deadline, deduped via localStorage
  useEffect(() => {
    if (!projects.length) return;
    const now = new Date();
    now.setHours(0, 0, 0, 0);

    // Only notify about projects this user can actually open, otherwise a
    // contributor gets deadline alerts linking to a project they can't see.
    projects
      .filter((p) => ownsProject(p))
      .forEach((project) => {
        if (project.status === "completed") return;
        const deadlineDate = project.deadline.split("T")[0];
        const storageKey = `deadline_notified_${project.id}_${deadlineDate}`;
        if (notifiedDeadlines.current.has(storageKey)) return;
        if (localStorage.getItem(storageKey)) {
          notifiedDeadlines.current.add(storageKey);
          return;
        }
        const deadline = new Date(deadlineDate + "T00:00:00");
        const daysLeft = Math.ceil((deadline.getTime() - now.getTime()) / 86_400_000);
        if (daysLeft <= 7 && daysLeft >= 0) {
          notifiedDeadlines.current.add(storageKey);
          localStorage.setItem(storageKey, "1");
          const when = daysLeft === 0 ? "today" : daysLeft === 1 ? "tomorrow" : `in ${daysLeft} days`;
          addNotification({
            prefId: "n-2",
            icon: "project",
            title: `Deadline ${when}: ${project.name}`,
            body: `"${project.name}" is due ${when}. Progress: ${project.progress}%.`,
            href: `/projects/${project.id}`,
          });
        }
      });
  }, [projects, ownsProject]);

  /* ─── derived ──────────────────────────────────────────────────── */

  // TicketWatcher persists a ticket's card once, on arrival, with an empty
  // assignee list and a backlog column, and never revisits it, so assigning
  // or progressing the ticket afterwards left the board showing a stale
  // "unassigned, backlog" card forever. The ticket stays the source of truth
  // for those fields, so re-apply it on read.
  //
  // Ordering matters: this runs before the visibility filter below, otherwise
  // the assignee wouldn't see their own ticket, having been matched against
  // the empty list that was persisted.
  const liveTicketByCardId = new Map(tickets.map((t) => [`ticket-${t.id}`, t]));
  const syncedCards = cards.map((c) => {
    const t = liveTicketByCardId.get(c.id);
    if (!t) return c;
    const synced = {
      ...c,
      // An unassigned ticket leaves whatever the board has, so assigning
      // someone directly on the card still works.
      assignees: t.assigneeName ? [t.assigneeName] : c.assignees,
      priority: t.priority === "urgent" ? ("high" as const) : t.priority,
    };

    // The column follows the ticket only when the ticket has actually said
    // something. A ticket with no metadata row has no recorded status, and
    // the "open" it reports is a fallback, not a statement: treating that as
    // the ticket's opinion overrode every card whose ticket nobody had
    // triaged. On this board that was 21 rows yanked into Backlog on the
    // first poll after load, including work already marked done, which is
    // why the board appeared to show the right thing and then rearrange
    // itself a second later.
    //
    // When the ticket has been triaged, the later of the two wins: a status
    // set on the Tickets page moves the card, and a move made here after
    // that stays put.
    const ticketDecided = t.updatedAt;
    const movedSince = c.columnSetAt && (!ticketDecided || c.columnSetAt > ticketDecided);
    if (ticketDecided && !movedSince) {
      return { ...synced, column: TICKET_STATUS_TO_COL[t.status] };
    }
    return synced;
  });

  // Record-level visibility: non-administrators only see what they're assigned.
  // Filtered per source rather than on the merged list, because a project's
  // card carries only `team` as its assignees, the owner would otherwise lose
  // sight of their own project.
  const exportData = () => ({
    filename: "tasks",
    title: "Tasks",
    headers: ["Title", "Type", "Column", "Priority", "Assignees", "Due", "Progress", "Tags", "Project"],
    rows: visibleCards.map((c) => [
      c.title, c.type, COLUMNS.find((col) => col.id === c.column)?.label ?? c.column, c.priority,
      c.assignees.join(", "), c.dueDateTbd ? "TBD" : (c.dueDate || ""),
      c.progress == null ? "" : `${c.progress}%`, c.tags.join(", "),
      projects.find((p) => p.id === c.projectId)?.name ?? "",
    ]),
  });

  // Tasks are private: yours, shared with you, or a thread you were copied
  // on - and never "everything, because you're an administrator". The same
  // five clauses are enforced in the database
  // (supabase/migration-task-visibility.sql), so this filter decides what is
  // worth rendering, not what is allowed.
  const visibleCards = syncedCards.filter((c) => canSeeTask(c));
  const visibleProjects = projects.filter((p) => ownsProject(p));
  // Tickets are the deliberate exception: everyone sees every ticket card,
  // assigned or not. Triage is shared work, and a ticket nobody can see is a
  // ticket nobody answers.
  const visibleTickets = tickets;

  // Project-derived cards (live from Firestore via subscribeProjects)
  const projectCards: KanbanCard[] = visibleProjects.map((p) => {
    const colMap: Record<Project["status"], KanbanColumn> = {
      active: "in-progress",
      overdue: "review",
      "on-hold": "backlog",
      completed: "done",
      cancelled: "done",
    };
    return {
      id: `proj-${p.id}`,
      type: "project" as const,
      title: p.name,
      description: p.description || "",
      column: colMap[p.status],
      priority: p.priority,
      assignees: p.team,
      dueDate: p.deadline.split("T")[0],
      tags: [p.isp, p.clientName].filter(Boolean) as string[],
      projectId: p.id,
      progress: p.progress,
    };
  });

  // Ticket-derived cards (live from useUnifiedTickets, email + manual tickets;
  // the hook itself already omits email tickets when Microsoft mail isn't connected).
  // Skip tickets TicketWatcher has already synced into a persisted task card
  // (same `ticket-<id>` id scheme), otherwise both would render with the same key.
  const persistedCardIds = new Set(visibleCards.map((c) => c.id));
  const ticketCards: KanbanCard[] = visibleTickets
    .filter((t) => !persistedCardIds.has(`ticket-${t.id}`))
    .map(ticketToCard);

  // Stamps a newly-created card so it stays visible to whoever made it.
  // Since tasks are now filtered by assignment at the database, a card saved
  // with nobody on it would be readable only by administrators, so a member
  // creating one with no assignee is put on it themselves, and `createdBy`
  // backs that up if they later hand it off and then take themselves off.
  function stampNewCard(card: KanbanCard): KanbanCard {
    const assignees = card.assignees.length === 0 && !seesAll && myName ? [myName] : card.assignees;
    return { ...card, assignees, createdBy: myEmployeeId || undefined };
  }

  function ticketToCard(t: (typeof tickets)[number]): KanbanCard {
    return {
      id: `ticket-${t.id}`,
      type: "ticket" as const,
      title: t.subject,
      description: t.description ?? t.snippet ?? "",
      column: TICKET_STATUS_TO_COL[t.status],
      // KanbanPriority has no "urgent" tier, collapse it into "high" and
      // surface the distinction via a tag instead of losing the signal.
      priority: t.priority === "urgent" ? "high" : t.priority,
      assignees: t.assigneeName ? [t.assigneeName] : [],
      dueDate: t.receivedAt.split("T")[0],
      tags: [t.source, ...(t.priority === "urgent" ? ["Urgent"] : [])],
      // Only email tickets have a working detail route (`/tickets/[id]` resolves
      // Graph thread ids), manual tickets show inline info with no dead link.
      ticketId: t.source === "email" ? t.id : undefined,
    };
  }

  // All cards: user-created kanban cards + live project cards + live ticket cards
  const allCards = [...visibleCards, ...projectCards, ...ticketCards];

  const todayMeetings = visibleCards.filter((c) => c.type === "meeting" && c.meetingDate === todayStr);

  // Board stats
  const statsOverdue = allCards.filter(
    (c) => !c.dueDateTbd && c.dueDate && c.dueDate < TODAY && c.column !== "done",
  ).length;
  const statsDueToday = allCards.filter((c) => (c.type === "meeting" ? c.meetingDate : c.dueDate) === TODAY).length;
  const statsInProgress = allCards.filter((c) => c.column === "in-progress").length;
  const statsMeetingsToday = todayMeetings.length;

  // "My Tasks" compares against the employee-row name from useVisibility, not
  // authUser.displayName. Assignees are stored as employees.name, while
  // displayName prefers the Supabase user_metadata value, they coincide only
  // while that metadata is unset, so keying off it meant the tab would quietly
  // match nothing the moment anyone set a display name on their account.
  //
  // Deliberately not isMine(): that returns true for everything an
  // administrator can see, which is the wrong answer for a "just mine" filter.
  const assignedToMe = (c: KanbanCard) =>
    myName !== "" && c.assignees.some((a) => a?.trim().toLowerCase() === myName.trim().toLowerCase());

  function matchesSearch(c: KanbanCard) {
    const q = search.toLowerCase();
    return (
      !q ||
      c.title.toLowerCase().includes(q) ||
      c.description.toLowerCase().includes(q) ||
      c.tags.some((t) => t.toLowerCase().includes(q)) ||
      c.assignees.some((a) => a.toLowerCase().includes(q))
    );
  }

  const filtered = allCards.filter((c) => {
    const matchesType =
      filter === "all"
        ? true
        : filter === "task"
          ? c.type === "task"
          : filter === "meeting"
            ? c.type === "meeting"
            : filter === "project"
              ? c.type === "project"
              : filter === "high"
                ? c.priority === "high"
                : filter === "mine"
                  ? assignedToMe(c)
                  : true;
    return matchesType && matchesSearch(c);
  });

  // Completed tab: any task, meeting, or project that reached "done"
  const completedCards = allCards.filter((c) => c.column === "done" && matchesSearch(c));

  // Follow Up tab: projects currently sitting in the project detail page's "Follow Up" phase
  const followUpProjectIds = new Set(
    projects.filter((p) => p.status !== "completed" && getCurrentPhaseId(p) === "followup").map((p) => p.id),
  );
  const followUpCards = projectCards.filter(
    (c) => c.projectId && followUpProjectIds.has(c.projectId) && matchesSearch(c),
  );

  const filterTabs: { key: Filter; label: string }[] = [
    { key: "all", label: "All" },
    { key: "task", label: "Tasks" },
    { key: "meeting", label: "Meetings" },
    { key: "project", label: "Projects" },
    { key: "high", label: "High Priority" },
    { key: "mine", label: "My Tasks" },
  ];

  /* ─── undo / redo ──────────────────────────────────────────────────
     Only column moves are recorded: those are the changes a slip of the
     hand makes - a card dropped in the wrong list, a tick hit by mistake -
     and the ones with an exact inverse. Edits made in the drawer have
     their own form and their own Cancel, so folding them in here would
     promise an undo this stack can't honestly give. The history is
     per-session on purpose: an undo that outlives the page would start
     reversing moves somebody else has since built on.  */
  type Move = { id: string; title: string; from: KanbanColumn; to: KanbanColumn };
  const [history, setHistory] = useState<Move[]>([]);
  const [historyAt, setHistoryAt] = useState(0); // how many of them are applied
  const canUndo = historyAt > 0;
  const canRedo = historyAt < history.length;

  /* ─── drag & drop ──────────────────────────────────────────────── */
  function handleDragStart(e: React.DragEvent<HTMLDivElement>, id: string) {
    e.dataTransfer.setData("cardId", id);
    e.dataTransfer.effectAllowed = "move";
    setDraggingId(id);
  }
  function handleDragOver(e: React.DragEvent<HTMLElement>, col: KanbanColumn) {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setDragOverCol(col);
  }
  const COL_TO_STATUS: Record<KanbanColumn, Project["status"]> = {
    backlog: "on-hold",
    "in-progress": "active",
    review: "overdue",
    done: "completed",
  };

  // Moving a card is no longer only something a drag does - the tick on the
  // card marks it done in one click - so the three cases (a project, a
  // ticket whose column is derived from the ticket itself, a plain task)
  // live here rather than inside the drop handler.
  function moveCard(id: string, col: KanbanColumn, record = true) {
    if (record) {
      const card = allCards.find((c) => c.id === id);
      if (!card || card.column === col) return;
      const move: Move = { id, title: card.title, from: card.column, to: col };
      // A fresh move after an undo drops the moves that were ahead of it,
      // the way every undo stack does: there is no longer one timeline.
      setHistory((h) => [...h.slice(0, historyAt), move]);
      setHistoryAt((n) => n + 1);
    }
    {
      if (id.startsWith("proj-")) {
        const projectId = id.slice(5);
        updateProject(projectId, { status: COL_TO_STATUS[col] }).catch((err) =>
          setMoveError(getErrorMessage(err, "Couldn't move that project")),
        );
      } else if (liveTicketByCardId.has(id)) {
        // The card's column is derived from the ticket, so writing only the
        // task row would snap straight back on the next render. Move the
        // ticket instead and let the card follow.
        const ticket = liveTicketByCardId.get(id)!;
        const patch = { status: COL_TO_TICKET_STATUS[col] };
        const write = ticket.source === "email" ? upsertTicket(ticket.id, patch) : upsertManualTicket(ticket.id, patch);
        write.catch((err) => setMoveError(getErrorMessage(err, "Couldn't move that ticket")));
        // The card's own column is stamped as well, both for anything reading
        // it directly (search, the completed tab) and so the merge above knows
        // the move was deliberate. Shown immediately rather than waiting for
        // the ticket to come back round, which is a poll away.
        const movedAt = new Date().toISOString();
        setCards((prev) =>
          prev.map((c) => (c.id === id ? { ...c, column: col, columnSetAt: movedAt } : c)),
        );
        updateTask(id, { column: col, columnSetAt: movedAt }).catch((err) =>
          setMoveError(getErrorMessage(err, "Couldn't move that card")),
        );
      } else {
        const movedAt = new Date().toISOString();
        setCards((prev) =>
          prev.map((c) => (c.id === id ? { ...c, column: col, columnSetAt: movedAt } : c)),
        );
        updateTask(id, { column: col, columnSetAt: movedAt }).catch((err) =>
          setMoveError(getErrorMessage(err, "Couldn't move that card")),
        );
      }
    }
  }

  function undoMove() {
    if (!canUndo) return;
    const m = history[historyAt - 1];
    setHistoryAt((n) => n - 1);
    moveCard(m.id, m.from, false);
  }
  function redoMove() {
    if (!canRedo) return;
    const m = history[historyAt];
    setHistoryAt((n) => n + 1);
    moveCard(m.id, m.to, false);
  }

  // Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z, except while typing: the search box and
  // the drawers have their own undo, and stealing it there would be worse
  // than not offering one.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key.toLowerCase() !== "z" || !(e.ctrlKey || e.metaKey)) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      e.preventDefault();
      if (e.shiftKey) redoMove();
      else undoMove();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function handleDrop(e: React.DragEvent<HTMLElement>, col: KanbanColumn) {
    e.preventDefault();
    const id = e.dataTransfer.getData("cardId");
    if (id) moveCard(id, col);
    setDraggingId(null);
    setDragOverCol(null);
  }
  function handleDragEnd() {
    setDraggingId(null);
    setDragOverCol(null);
  }

  // Ticket cards are read-only references, not editable tasks, route them to
  // the ticket's own detail page instead of opening the generic edit drawer.
  function handleCardClick(card: KanbanCard) {
    if (card.type === "ticket") {
      if (card.ticketId) router.push(`/tickets/${card.ticketId}`);
      return;
    }
    setSelectedCard(card);
    setDetailOpen(true);
  }

  /* ─── render ─────────────────────────────────────────────────────── */
  return (
    <div>
      <Header
        title="Tasks"
        subtitle="What is on, who has it, and what is overdue"
        actions={
          <>
            {/* Undo sits next to the controls that cause the moves, not in a
                menu: the moment you want it is the moment after the slip. */}
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={undoMove}
                disabled={!canUndo}
                data-tip={canUndo ? `Undo moving "${history[historyAt - 1].title}"` : "Nothing to undo"}
                aria-label="Undo the last move"
                className="btn btn-ghost btn-sm btn-icon"
              >
                <Undo2 />
              </button>
              <button
                type="button"
                onClick={redoMove}
                disabled={!canRedo}
                data-tip={canRedo ? `Redo moving "${history[historyAt].title}"` : "Nothing to redo"}
                aria-label="Redo the last undone move"
                className="btn btn-ghost btn-sm btn-icon"
              >
                <Redo2 />
              </button>
            </div>
            <ExportMenu data={exportData} disabled={visibleCards.length === 0} />
            <div className="flex items-center gap-2">
              <button
                onClick={() => {
                  setDefaultCol(undefined);
                  setMeetingDrawerOpen(true);
                }}
                className="btn btn-secondary btn-sm"
              >
                <Video />
                Schedule
              </button>
              <button
                onClick={() => {
                  setDefaultCol(undefined);
                  setTaskDrawerOpen(true);
                }}
                className="btn btn-primary btn-sm"
              >
                <Plus />
                New task
              </button>
            </div>
          </>
        }
      />

      {/* ── Today's meetings banner ─────────────────────────────────── */}
      {todayMeetings.length > 0 && (
        <div className="bg-white border border-[#fde68a] rounded-xl px-4 py-3 mb-5 flex items-center gap-3 flex-wrap">
          <div className="flex items-center gap-1.5 shrink-0">
            <CalendarDays className="w-3.5 h-3.5 text-[#b45309]" />
            <span className="text-[12.5px] font-semibold text-[#b45309]">Today</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {todayMeetings.map((m) => {
              const cfg = m.platform ? PLATFORM_CONFIG[m.platform] : null;
              return (
                <div
                  key={m.id}
                  className="flex items-center gap-2 max-w-full bg-[#fffbeb] border border-[#fde68a] rounded-lg px-3 py-1.5"
                >
                  {cfg && (
                    <span
                      className="w-3.5 h-3.5 rounded-full text-white text-[11px] font-bold flex items-center justify-center shrink-0"
                      style={{ backgroundColor: cfg.color }}
                    >
                      {cfg.letter === "📍" ? "📍" : cfg.letter}
                    </span>
                  )}
                  <span className="text-[12.5px] font-medium text-[#0a0a0a] truncate">{m.title}</span>
                  {m.meetingTime && (
                    <span className="text-[11px] text-[#666] shrink-0">{formatTime(m.meetingTime)}</span>
                  )}
                  {m.meetingUrl && (
                    <a
                      href={m.meetingUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[11px] font-semibold text-[#0070f3] hover:underline flex items-center gap-0.5"
                    >
                      Join <ExternalLink className="w-2.5 h-2.5" />
                    </a>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ── Stats row ───────────────────────────────────────────────── */}
      <div className="card grid grid-cols-2 sm:grid-cols-4 sm:flex sm:items-center gap-px bg-line mb-5 overflow-hidden">
        {[
          { value: statsOverdue, label: "Overdue", valueColor: statsOverdue > 0 ? "text-ink-rose" : "text-fg" },
          { value: statsDueToday, label: "Due today", valueColor: statsDueToday > 0 ? "text-ink-amber" : "text-fg" },
          { value: statsInProgress, label: "In progress", valueColor: "text-brand-strong" },
          { value: statsMeetingsToday, label: "Meetings today", valueColor: statsMeetingsToday > 0 ? "text-ink-indigo" : "text-fg" },
        ].map(({ value, label, valueColor }) => (
          <div key={label} className="bg-surface sm:flex-1 px-4 sm:px-5 py-3.5 text-center">
            <p className={`text-[22px] font-bold tabular-nums leading-none ${valueColor}`}>{value}</p>
            <p className="text-[11px] text-fg-muted mt-1.5 font-medium uppercase tracking-wide">{label}</p>
          </div>
        ))}
      </div>

      {/* ── Toolbar ─────────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-center justify-between gap-2 mb-5">
        <div className="flex items-center gap-2 flex-wrap">
          {/* View toggle */}
          <div className="segmented flex-wrap">
            {(["board", "completed", "followup"] as View[]).map((v) => {
              const Icon = VIEW_CONFIG[v].icon;
              return (
                <button
                  key={v}
                  onClick={() => setView(v)}
                  aria-pressed={view === v}
                  className="segmented-item inline-flex items-center gap-1.5"
                >
                  <Icon className="w-3.5 h-3.5" />
                  {VIEW_CONFIG[v].label}
                </button>
              );
            })}
          </div>

          {/* Filter tabs */}
          {view === "board" && (
            <div className="segmented flex-wrap">
              {filterTabs.map((f) => (
                <button
                  key={f.key}
                  onClick={() => setFilter(f.key)}
                  aria-pressed={filter === f.key}
                  className="segmented-item"
                >
                  {f.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Search */}
        <div className="relative w-full sm:w-64">
          <Search className="w-3.5 h-3.5 text-fg-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            placeholder="Search tasks"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="input h-8 w-full pl-8 rounded-full"
          />
        </div>
      </div>

      {/* ── Board view ───────────────────────────────────────────────── */}
      {view === "board" && (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4 items-start">
          {COLUMNS.map((col) => {
            const colCards = filtered.filter((c) => c.column === col.id);
            const isOver = dragOverCol === col.id;
            const overdueCount = colCards.filter((c) => !c.dueDateTbd && c.dueDate && c.dueDate < TODAY).length;
            return (
              <section
                key={col.id}
                onDragOver={(e) => handleDragOver(e, col.id)}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOverCol(null);
                }}
                onDrop={(e) => handleDrop(e, col.id)}
                className={`rounded-[18px] p-2.5 flex flex-col min-h-40 min-w-0 transition-colors ${
                  isOver ? "bg-brand-tint ring-2 ring-brand/30" : "bg-surface-3/70"
                }`}
              >
                <header className="flex items-center justify-between gap-2 px-1.5 pt-0.5 pb-2.5">
                  <div className="flex items-center gap-2 flex-wrap min-w-0">
                    <span className={`inline-flex items-center h-6 px-2.5 rounded-full text-[12.5px] font-semibold ${col.tone}`}>
                      {col.label}
                    </span>
                    <span className="text-[13px] text-fg-muted tabular-nums">{colCards.length}</span>
                    {overdueCount > 0 && (
                      <span className="inline-flex items-center h-5 px-2 rounded-full bg-tint-rose text-ink-rose text-[11px] font-bold tabular-nums">
                        {overdueCount} overdue
                      </span>
                    )}
                  </div>
                  <button
                    onClick={() => {
                      setDefaultCol(col.id);
                      setTaskDrawerOpen(true);
                    }}
                    data-tip={`Add to ${col.label}`}
                    aria-label={`Add to ${col.label}`}
                    className="btn btn-ghost btn-sm btn-icon w-7 h-7"
                  >
                    <Plus />
                  </button>
                </header>

                <div className="space-y-2.5">
                  {colCards.length === 0 && (
                    <p className="text-[13px] text-fg-muted text-center py-8">
                      {isOver ? "Drop it here" : "Nothing here."}
                    </p>
                  )}
                  {colCards.map((card) => (
                    <Card
                      key={card.id}
                      card={card}
                      onDragStart={(e) => handleDragStart(e, card.id)}
                      onDragEnd={handleDragEnd}
                      isDragging={draggingId === card.id}
                      isReadOnly={card.type === "ticket" || !canEditTask(card)}
                      onClick={() => handleCardClick(card)}
                      onToggleDone={
                        card.type === "ticket" || !canEditTask(card)
                          ? undefined
                          : () => moveCard(card.id, "done")
                      }
                    />
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}

      {/* ── Completed view ──────────────────────────────────────────────── */}
      {view === "completed" && (
        <div>
          <div className="flex items-center gap-2 mb-4">
            <CheckCircle2 className="w-4 h-4 text-[#22c55e]" />
            <h2 className="text-sm font-semibold text-[#0a0a0a]">Completed</h2>
            <span className="text-[11px] font-medium text-[#999] bg-[#f5f5f5] px-1.5 py-0.5 rounded-full tabular-nums">
              {completedCards.length}
            </span>
          </div>
          {completedCards.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 rounded-xl border border-dashed border-[#e8e8e8]">
              <CheckCircle2 className="w-7 h-7 text-[#e8e8e8] mb-2" />
              <p className="text-[12.5px] text-[#bbb]">Nothing completed yet</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
              {completedCards.map((card) => (
                <Card
                  key={card.id}
                  card={card}
                  onDragStart={() => {}}
                  onDragEnd={() => {}}
                  isDragging={false}
                  isReadOnly
                  onClick={() => handleCardClick(card)}
                  onToggleDone={
                    card.type === "ticket" || !canEditTask(card)
                      ? undefined
                      : () => moveCard(card.id, "in-progress")
                  }
                />
              ))}
            </div>
          )}
        </div>
      )}

      {/* ── Follow Up view ──────────────────────────────────────────────── */}
      {view === "followup" && (
        <div>
          <div className="flex items-center gap-2 mb-1.5">
            <Flag className="w-4 h-4 text-[#f59e0b]" />
            <h2 className="text-sm font-semibold text-[#0a0a0a]">Follow Up</h2>
            <span className="text-[11px] font-medium text-[#999] bg-[#f5f5f5] px-1.5 py-0.5 rounded-full tabular-nums">
              {followUpCards.length}
            </span>
          </div>
          <p className="text-[12.5px] text-[#999] mb-4">
            Projects currently in the Follow Up phase: post-launch actions, client feedback, and handoff docs.
          </p>
          {followUpCards.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 rounded-xl border border-dashed border-[#e8e8e8]">
              <Flag className="w-7 h-7 text-[#e8e8e8] mb-2" />
              <p className="text-[12.5px] text-[#bbb]">No projects in follow up</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
              {followUpCards.map((card) => (
                <Card
                  key={card.id}
                  card={card}
                  onDragStart={() => {}}
                  onDragEnd={() => {}}
                  isDragging={false}
                  isReadOnly
                  onClick={() => handleCardClick(card)}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {/* Drawers */}
      <AddTaskDrawer
        open={taskDrawerOpen}
        onClose={() => {
          setTaskDrawerOpen(false);
          setDefaultCol(undefined);
        }}
        onAdd={(card) => {
          addTask(stampNewCard(card)).catch(console.error);
        }}
        defaultColumn={defaultCol}
      />
      <AddMeetingDrawer
        open={meetingDrawerOpen}
        onClose={() => setMeetingDrawerOpen(false)}
        onAdd={(card) => {
          addTask(stampNewCard(card)).catch(console.error);
        }}
      />
      <TaskDetailDrawer
        card={selectedCard}
        open={detailOpen}
        onClose={() => {
          setDetailOpen(false);
          setSelectedCard(null);
        }}
        onUpdate={async (id, patch) => {
          await updateTask(id, patch);
        }}
        onDelete={async (id) => {
          await removeTask(id);
        }}
      />
    </div>
  );
}

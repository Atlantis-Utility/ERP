"use client";

import { useMemo } from "react";
import { useAuth } from "./auth-context";
import { useEmployees } from "./db/employees";
import type { Project } from "./mock-projects";

// Record-level visibility for tasks and projects: you see what you're assigned
// to, administrators see everything.
//
// Assignments are stored as employee *names*, not ids. KanbanCard.assignees,
// Project.owner/team and Ticket.assigneeName all hold the string from
// employees.name (see AddTaskDrawer and AddProjectDrawer, which build their
// pickers from `emp.name`). So the identity to compare against is the name on
// the current user's employee row, not their employee id or auth display name,
// which can differ.
//
// For TASKS this now mirrors real enforcement: supabase/migration-record-access.sql
// puts the same rule ("assigned to you, or you created it, or you're an
// administrator") in an RLS policy on the tasks table, so a member's fetch
// returns nothing else to begin with. Keeping the filter here as well is not
// redundant, the board also renders project- and ticket-derived cards that
// never existed as task rows, and those still need filtering client-side.
//
// For PROJECTS it remains UI filtering only: `projects` is still under a
// blanket authenticated read/write policy, so a determined user could read
// those rows straight from the API. It hides project records; it does not
// protect them.

/** The parts of a task card that decide who may see it. */
export interface TaskLike {
  id?: string;
  type?: string;
  assignees?: readonly (string | undefined | null)[];
  sharedWith?: readonly string[];
  participants?: readonly string[];
  createdBy?: string;
}

export interface Visibility {
  /** Administrators, and bootstrap admins with no employee record. */
  seesAll: boolean;
  /** The current user's employee name; "" when no employee row matches. */
  myName: string;
  /** True when any of these assignee names is the current user (or they see all). */
  isMine: (names: readonly (string | undefined | null)[]) => boolean;
  /** Owner counts as assigned, not just the team list. */
  ownsProject: (project: Pick<Project, "owner" | "team">) => boolean;
  /**
   * Who may see a task. Deliberately does NOT honour `seesAll`.
   *
   * Everything else on this page widens for an administrator. Tasks do not:
   * a personal task is personal, and both administrators here are ordinary
   * people with their own boards. Matches the RLS in
   * supabase/migration-task-visibility.sql clause for clause, so the UI
   * never shows a card the database would refuse, and never hides one it
   * would allow.
   */
  canSeeTask: (card: TaskLike) => boolean;
  /**
   * Who may move, edit or delete one. The same list minus `participants`:
   * being copied on the mail that raised a task is a reason to see it, not
   * a reason to be able to change it.
   */
  canEditTask: (card: TaskLike) => boolean;
  /**
   * "Is this mine" — for the personal panels, not the board.
   *
   * Narrower than canSeeTask on purpose, and narrow in both directions. It
   * drops the ticket clause, because a panel headed "Your work" that listed
   * every ticket in the company would be useless; and it drops
   * `participants`, because being copied on a mail is awareness, not an
   * assignment. It also ignores `seesAll`: an administrator's own to-do list
   * is their own, not everybody's.
   */
  isMyTask: (card: TaskLike) => boolean;
}

export function useVisibility(): Visibility {
  const { authUser } = useAuth();
  const employees = useEmployees();

  // Read to primitives first so the memo closes over those rather than the
  // whole authUser object, which would widen its inferred dependencies.
  const accessEmployeeId = authUser?.accessEmployeeId ?? "";
  const email = authUser?.email?.trim().toLowerCase() ?? "";
  const seesAll = authUser?.isUnrestricted ?? false;

  const myName = useMemo(() => {
    const byId = accessEmployeeId ? employees.find((e) => e.id === accessEmployeeId) : undefined;
    const row = byId ?? (email ? employees.find((e) => e.email?.trim().toLowerCase() === email) : undefined);
    return row?.name ?? "";
  }, [accessEmployeeId, email, employees]);

  return useMemo(() => {
    const matches = (name: string | undefined | null) =>
      Boolean(name && myName && name.trim().toLowerCase() === myName.trim().toLowerCase());

    // A ticket card is everyone's: triage is shared work. Two tests because
    // there are two kinds - TicketWatcher persists `ticket-<id>` rows that
    // still carry type "task", while the board builds live `type: "ticket"`
    // cards from the tickets list.
    const isTicket = (c: TaskLike) =>
      c.type === "ticket" || Boolean(c.id && c.id.startsWith("ticket-"));

    const mine = (c: TaskLike) =>
      (c.assignees ?? []).some(matches) ||
      Boolean(c.createdBy && accessEmployeeId && c.createdBy === accessEmployeeId) ||
      (c.sharedWith ?? []).some(matches);

    const copiedIn = (c: TaskLike) =>
      Boolean(email) && (c.participants ?? []).some((a) => a.trim().toLowerCase() === email);

    return {
      seesAll,
      myName,
      // No employee name means nothing can match, so a restricted login with no
      // employee record sees an empty board rather than everything.
      isMine: (names) => seesAll || names.some(matches),
      ownsProject: (project) => seesAll || matches(project.owner) || (project.team ?? []).some(matches),
      canSeeTask: (c) => isTicket(c) || mine(c) || copiedIn(c),
      canEditTask: (c) => isTicket(c) || mine(c),
      isMyTask: (c) => mine(c),
    };
  }, [seesAll, myName, email, accessEmployeeId]);
}

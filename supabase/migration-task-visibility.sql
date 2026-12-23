-- Tasks become private, with three named ways in.
--
-- The rule this replaces was "assignee, creator, or administrator", and the
-- last clause is the one being removed: an administrator could read every
-- task in the company, so a personal task was never actually personal, and
-- the mailbox digests raised for one person appeared on the other
-- administrator's board as well.
--
-- What a person can now SEE:
--
--   a ticket card          everyone — triage is shared work and always was
--   assigned to them       unchanged
--   created by them        unchanged, so a task you raise before deciding
--                          who owns it does not vanish on you
--   shared with them       new: data->'sharedWith', employee names
--   on the mail            new: data->'participants', company addresses
--                          taken from the thread an email-raised task came
--                          from — sender, To and CC
--
-- What a person can CHANGE is deliberately narrower: everything above except
-- the last. Being copied on the mail that raised a task is a reason to see
-- it; it is not a reason to be able to move it or delete it.
--
-- Administrators keep nothing here. Both of them resolve to an employee name
-- through the email fallback in erp_actor_employee_id() (verified against the
-- live table: employee_id is null on both admin profiles and the fallback is
-- what saves them), so they still see their own work, their own tickets, and
-- anything anybody shares with them — and nothing else.
--
-- Run once in the Supabase SQL editor. Safe to re-run.

-- ── a ticket card ────────────────────────────────────────────────────────
-- Two tests because there are two kinds, written by different code.
--
-- TicketWatcher persists one row per arriving email ticket with the id
-- `ticket-<id>` and, confusingly, type "task" — the board branches on
-- `card.type === "ticket"` for read-only rendering and the detail link, and
-- those rows want neither. All 77 of the currently unassigned, uncreated
-- rows in the table are exactly these, which is why removing the admin
-- bypass strands nothing: they become everyone's instead of nobody's.
--
-- The board also builds live `type: "ticket"` cards from the tickets list;
-- those are not rows here, but the test covers them if one is ever saved.
create or replace function task_is_ticket(p_id text, p_data jsonb) returns boolean
language sql immutable
as $$
  select p_id like 'ticket-%' or p_data->>'type' = 'ticket';
$$;

-- ── shared with the caller ───────────────────────────────────────────────
-- Same shape and same case/whitespace tolerance as task_assigned_to_actor:
-- these are hand-picked names and " Yash Harale" is not a different person.
create or replace function task_shared_with_actor(p_data jsonb) returns boolean
language sql stable security definer set search_path = public
as $$
  select case
    when (select erp_actor_employee_name()) is null then false
    when jsonb_typeof(p_data->'sharedWith') <> 'array' then false
    else exists (select 1 from jsonb_array_elements_text(p_data->'sharedWith') a
       where lower(btrim(a)) = lower(btrim((select erp_actor_employee_name()))))
  end;
$$;

-- ── on the mail the task came from ───────────────────────────────────────
-- Matched on the address the caller signs in with, not on their employee
-- row's email: the mail was sent to a mailbox, and the mailbox is the thing
-- the login proves. They are the same string today for all seven employees;
-- keeping the comparison on auth.users means it stays true if the employees
-- table drifts.
create or replace function task_includes_actor_email(p_data jsonb) returns boolean
language sql stable security definer set search_path = public, auth
as $$
  select case
    when jsonb_typeof(p_data->'participants') <> 'array' then false
    else exists (
      select 1 from jsonb_array_elements_text(p_data->'participants') a
      where lower(btrim(a)) = lower((select u.email from auth.users u where u.id = auth.uid())))
  end;
$$;

-- ── the policies ─────────────────────────────────────────────────────────
alter table tasks enable row level security;

drop policy if exists "authenticated read/write" on tasks;
drop policy if exists "assignee, creator, or admin can read tasks" on tasks;
drop policy if exists "assignee, creator, or admin can update tasks" on tasks;
drop policy if exists "assignee, creator, or admin can delete tasks" on tasks;
drop policy if exists "own, shared, copied-in, or a ticket" on tasks;
drop policy if exists "own, shared, or a ticket can update tasks" on tasks;
drop policy if exists "own, shared, or a ticket can delete tasks" on tasks;

create policy "own, shared, copied-in, or a ticket" on tasks
  for select using (
    task_is_ticket(id, data)
    or task_assigned_to_actor(data)
    or (data->>'createdBy' is not null and data->>'createdBy' = (select erp_actor_employee_id()))
    or task_shared_with_actor(data)
    or task_includes_actor_email(data)
  );

-- Insert is unchanged and still open to any authenticated user: creating a
-- task reveals nothing, TicketWatcher runs for everyone and must be able to
-- persist a card for a newly-arrived ticket, and provenance cannot be forged
-- because a stamped creator has to be the caller.
drop policy if exists "authenticated can create tasks" on tasks;
create policy "authenticated can create tasks" on tasks
  for insert with check (auth.role() = 'authenticated'
    and (data->>'createdBy' is null or data->>'createdBy' = (select erp_actor_employee_id())));

-- WITH CHECK stays `true` for the same reason as before: USING has already
-- decided which rows may be touched, and handing a task to a teammate (or
-- taking yourself off it) has to be allowed to produce a row the editor can
-- no longer see.
create policy "own, shared, or a ticket can update tasks" on tasks
  for update using (
    task_is_ticket(id, data)
    or task_assigned_to_actor(data)
    or (data->>'createdBy' is not null and data->>'createdBy' = (select erp_actor_employee_id()))
    or task_shared_with_actor(data)
  ) with check (true);

create policy "own, shared, or a ticket can delete tasks" on tasks
  for delete using (
    task_is_ticket(id, data)
    or task_assigned_to_actor(data)
    or (data->>'createdBy' is not null and data->>'createdBy' = (select erp_actor_employee_id()))
    or task_shared_with_actor(data)
  );

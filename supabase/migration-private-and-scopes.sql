-- Private notes, and access fields only an administrator may change.
-- Run once, after migration-record-access.sql (it redefines that file's
-- employees_guard_access_fields).
--
-- 1. Notes: until now any signed-in person could read every note
--    ("authenticated read/write" in schema.sql); the Notes page only hid
--    them. A note is now readable by its author and the people it's shared
--    with (data.recipientIds), and only its author may change or delete it.
--    No administrator bypass, like tasks here: a note is a person's own.
-- 2. Employees: besides the access role and page access, a person may not
--    change their own page options, dashboard panels, Messages access or AI
--    abilities. Administrators (and the server) still can.

drop policy if exists "authenticated read/write" on notes;
drop policy if exists "author or recipient can read" on notes;
drop policy if exists "author can insert" on notes;
drop policy if exists "author can update" on notes;
drop policy if exists "author can delete" on notes;

create policy "author or recipient can read" on notes
  for select using (
    data->>'authorId' = (select erp_actor_employee_id())
    or coalesce(data->'recipientIds', '[]'::jsonb) ? (select erp_actor_employee_id())
  );

create policy "author can insert" on notes
  for insert with check (data->>'authorId' = (select erp_actor_employee_id()));

create policy "author can update" on notes
  for update using (data->>'authorId' = (select erp_actor_employee_id()))
  with check (data->>'authorId' = (select erp_actor_employee_id()));

create policy "author can delete" on notes
  for delete using (data->>'authorId' = (select erp_actor_employee_id()));

create or replace function employees_guard_access_fields() returns trigger
language plpgsql security definer set search_path = public, auth
as $$
begin
  if auth.uid() is null or (select erp_is_admin()) then
    return new;
  end if;

  if coalesce(new.data->>'accessRole', '') <> coalesce(old.data->>'accessRole', '') then
    raise exception 'Only an administrator can change an access role';
  end if;

  if coalesce(new.data->'access', '[]'::jsonb) <> coalesce(old.data->'access', '[]'::jsonb) then
    raise exception 'Only an administrator can change page access';
  end if;

  if coalesce(new.data->'pageOptions', 'null'::jsonb) is distinct from coalesce(old.data->'pageOptions', 'null'::jsonb) then
    raise exception 'Only an administrator can change what a page lets someone do';
  end if;

  if coalesce(new.data->'dashboard', 'null'::jsonb) is distinct from coalesce(old.data->'dashboard', 'null'::jsonb) then
    raise exception 'Only an administrator can change the dashboard';
  end if;

  if coalesce(new.data->'messagesScope', 'null'::jsonb) is distinct from coalesce(old.data->'messagesScope', 'null'::jsonb) then
    raise exception 'Only an administrator can change Messages access';
  end if;

  if coalesce(new.data->'aiAccess', 'null'::jsonb) is distinct from coalesce(old.data->'aiAccess', 'null'::jsonb) then
    raise exception 'Only an administrator can change AI access';
  end if;

  return new;
end;
$$;

-- Why deleting an employee silently did nothing.
--
-- Run this in the Supabase SQL editor.
--
-- user_profiles.employee_id references employees(id) with no ON DELETE
-- clause, which Postgres reads as NO ACTION: the delete is refused with
-- 23503 for anybody who has ever signed in. Five of the seven people on the
-- Employees page had such a row, so the button worked only for the two who
-- did not - and the drawer logged the refusal to the console instead of
-- showing it, so it looked like nothing happened at all.
--
-- SET NULL rather than CASCADE, deliberately. The login belongs to Microsoft
-- and to auth.users; it is not ours to destroy from here. Unlinking is enough
-- to end their access to the app, because requireEmployee() resolves a person
-- through this column and refuses when it is empty.

alter table user_profiles
  drop constraint if exists user_profiles_employee_id_fkey;

alter table user_profiles
  add constraint user_profiles_employee_id_fkey
  foreign key (employee_id) references employees(id) on delete set null;

-- What it looks like afterwards: delete_rule should read SET NULL.
--
--   select rc.delete_rule
--     from information_schema.referential_constraints rc
--    where rc.constraint_name = 'user_profiles_employee_id_fkey';

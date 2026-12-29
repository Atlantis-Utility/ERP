-- Fix: a credential shared with somebody who isn't an administrator never
-- reached their vault.
--
-- Run once in the Supabase SQL editor. Safe to re-run. Existing shares are
-- untouched and start working straight away, nothing has to be shared again.
--
-- vault_has_share() reads vault_shares, and the read policy on vault_shares
-- calls vault_has_share(). Running with the caller's rights, each call set
-- off the policy, which made the next call, until Postgres gave up. Admins
-- never saw it, because is_admin() answers first.
--
-- With definer rights the function reads the table without going through the
-- policy, which ends the loop. It gives nothing away: it only ever answers
-- whether the caller themselves (auth.uid()) holds a share.
create or replace function vault_has_share(p_entry_id uuid) returns boolean
language sql stable
security definer set search_path = public
as $$
  select exists (
    select 1 from vault_shares where entry_id = p_entry_id and grantee_uid = auth.uid()
  );
$$;

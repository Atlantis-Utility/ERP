-- Vault folders: a personal filing system over the credentials you can see.
--
-- Run once in the Supabase SQL editor. Safe to re-run — every statement is
-- idempotent (IF NOT EXISTS / CREATE OR REPLACE / DROP ... IF EXISTS).
--
-- Two decisions worth knowing before reading the DDL.
--
-- Folders are personal, not shared. A folder belongs to one employee and
-- nobody else can see it, list it, or file anything into it. It is a view
-- onto credentials, never a grant of access to them: putting an entry in a
-- folder gives nobody any permission they did not already have, and taking
-- it out takes none away. Sharing stays entirely in vault_shares.
--
-- Filing is per-person, which is why vault_entry_folders exists instead of
-- a folder_id column on vault_entries. A credential shared with you is
-- owned by somebody else and you cannot write to its row — but it is still
-- one of the credentials you have to keep track of, so you need to be able
-- to file it. Keying the filing on (entry, the person doing the filing)
-- means your filing and the owner's are independent, and neither can see
-- or disturb the other.

-- ── vault_folders ────────────────────────────────────────────────────────
create table if not exists vault_folders (
  id         uuid primary key default gen_random_uuid(),
  owner_uid  uuid not null references auth.users(id) on delete cascade,
  name       text not null,
  -- One of the six tokens in VAULT_FOLDER_COLORS (lib/vault-types.ts).
  -- Stored as a name rather than a hex so the palette can be restyled, and
  -- so a folder cannot carry a colour the dark theme has no mapping for.
  color      text not null default 'slate',
  -- Hand-ordered in the rail; ties break on name.
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Two folders with the same name in one person's rail would be a bug
  -- nobody could see. Different people may of course both have "Clients".
  unique (owner_uid, name)
);

create index if not exists vault_folders_owner_idx on vault_folders (owner_uid);

-- ── vault_entry_folders ──────────────────────────────────────────────────
-- Which folder one person has filed one entry into.
--
-- The primary key is (entry_id, owner_uid), not (entry_id, folder_id): one
-- folder per entry per person. Filing something again moves it rather than
-- putting it in two places, which is what "move to folder" should mean.
create table if not exists vault_entry_folders (
  entry_id  uuid not null references vault_entries(id) on delete cascade,
  folder_id uuid not null references vault_folders(id) on delete cascade,
  owner_uid uuid not null references auth.users(id) on delete cascade,
  filed_at  timestamptz not null default now(),
  primary key (entry_id, owner_uid)
);

create index if not exists vault_entry_folders_folder_idx on vault_entry_folders (folder_id);
create index if not exists vault_entry_folders_owner_idx  on vault_entry_folders (owner_uid);

-- Deleting a folder cascades to its filings and stops there. The entries
-- themselves are untouched and simply become unfiled again — a folder is
-- not a container that owns what is in it, and deleting one must never be
-- a way to lose a credential.

-- ── RLS ──────────────────────────────────────────────────────────────────
alter table vault_folders       enable row level security;
alter table vault_entry_folders enable row level security;

-- Strictly your own, with no admin override on either table.
--
-- Deliberate: the admin override on vault_entries exists so a company can
-- recover its credentials when somebody leaves, and it already shows an
-- admin every entry. How a colleague arranged their own rail is not a
-- credential and recovers nothing, so there is no reason for anyone else to
-- read it. Dropping the override also keeps these two tables out of the
-- recovery path entirely.
drop policy if exists "own folders" on vault_folders;
create policy "own folders" on vault_folders
  for select using (owner_uid = auth.uid());

-- Writes additionally need your vault open, the same gate the entries
-- themselves are behind, so a locked vault is uniformly read-nothing /
-- write-nothing rather than locked for secrets but open for filing.
drop policy if exists "create own folders" on vault_folders;
create policy "create own folders" on vault_folders
  for insert with check (owner_uid = auth.uid() and vault_is_unlocked());

drop policy if exists "update own folders" on vault_folders;
create policy "update own folders" on vault_folders
  for update using (owner_uid = auth.uid() and vault_is_unlocked())
  with check (owner_uid = auth.uid() and vault_is_unlocked());

drop policy if exists "delete own folders" on vault_folders;
create policy "delete own folders" on vault_folders
  for delete using (owner_uid = auth.uid() and vault_is_unlocked());

drop policy if exists "own filings" on vault_entry_folders;
create policy "own filings" on vault_entry_folders
  for select using (owner_uid = auth.uid());

-- Filing requires three things: it is your filing, the folder is yours, and
-- the entry is one you can actually see. The last clause is the one that
-- matters — vault_entries has its own RLS, so this subquery returns a row
-- only for an entry you own, were granted, or can see as an admin. Without
-- it, somebody could file an arbitrary uuid and learn whether it exists.
drop policy if exists "file into own folders" on vault_entry_folders;
create policy "file into own folders" on vault_entry_folders
  for insert with check (
    owner_uid = auth.uid()
    and vault_is_unlocked()
    and exists (select 1 from vault_folders f where f.id = folder_id and f.owner_uid = auth.uid())
    and exists (select 1 from vault_entries e where e.id = entry_id)
  );

drop policy if exists "refile within own folders" on vault_entry_folders;
create policy "refile within own folders" on vault_entry_folders
  for update using (owner_uid = auth.uid() and vault_is_unlocked())
  with check (
    owner_uid = auth.uid()
    and vault_is_unlocked()
    and exists (select 1 from vault_folders f where f.id = folder_id and f.owner_uid = auth.uid())
  );

drop policy if exists "unfile own filings" on vault_entry_folders;
create policy "unfile own filings" on vault_entry_folders
  for delete using (owner_uid = auth.uid() and vault_is_unlocked());

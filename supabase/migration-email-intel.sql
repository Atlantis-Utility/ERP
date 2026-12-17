-- Email intelligence: turn an Outlook mailbox into ERP contacts and tasks.
--
-- Run this by hand in the Supabase SQL editor (there is no DATABASE_URL in
-- this project). Safe to re-run.
--
-- Three tables, each earning its place:
--
--   email_sender_verdicts  the cache that makes the whole thing affordable.
--     A sender is judged once and the answer is kept, so the 98-odd vendor
--     domains that make up most of a month's mail cost one decision each,
--     ever. Without this the daily job would re-ask the model about
--     ringlogix.com forty times a week.
--
--   email_review_items     the queue of things nobody has confirmed. The
--     deliberate counterweight to writing into shared customer records: a
--     guess goes here, never into customer_profiles.
--
--   email_scan_state       where the last scan got to, per mailbox, so a run
--     that fails does not skip a day and a run that repeats does not
--     reprocess a week.

-- ── Sender verdicts ──────────────────────────────────────────────────────

create table if not exists email_sender_verdicts (
  address text primary key,
  display_name text not null default '',
  domain text not null,
  /*
   * contact   a human worth having in the ERP
   * automated no-reply, notifications, billing robots
   * internal  our own people
   * vendor    a supplier we deal with, not a customer contact
   * unknown   looked at, could not tell
   */
  kind text not null check (kind in ('contact', 'automated', 'internal', 'vendor', 'unknown')),
  /* RingLogix domain id when the sender was placed with a customer. */
  customer_id text,
  customer_name text,
  confidence text not null default 'low' check (confidence in ('high', 'low')),
  /* Who decided, so a human ruling is never overwritten by the next run. */
  decided_by text not null check (decided_by in ('rules', 'claude', 'human')),
  reason text not null default '',
  message_count int not null default 1,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  decided_at timestamptz not null default now()
);

create index if not exists email_sender_verdicts_customer_idx
  on email_sender_verdicts (customer_id) where customer_id is not null;
create index if not exists email_sender_verdicts_kind_idx
  on email_sender_verdicts (kind);

-- ── Review queue ─────────────────────────────────────────────────────────

create table if not exists email_review_items (
  id uuid primary key default gen_random_uuid(),
  /*
   * Which mailbox this came out of. Also the privacy boundary: the policies
   * below scope every row to the person whose mail it is, so turning this on
   * for a second employee later does not put their correspondence in front of
   * the first.
   */
  mailbox text not null,
  /*
   * contact_add      a new person at a customer we recognise
   * contact_update   someone we hold, with a detail that has changed
   * customer_unknown a business sender we could not place at all
   */
  kind text not null check (kind in ('contact_add', 'contact_update', 'customer_unknown')),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  sender_address text not null,
  customer_id text,
  customer_name text,
  /* {name, email, phone, designation} - what would be written on approval. */
  proposed jsonb not null default '{}'::jsonb,
  /* {subject, receivedAt, messageId, reason} - why we think so. */
  evidence jsonb not null default '{}'::jsonb,
  confidence text not null default 'low' check (confidence in ('high', 'low')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by text,
  /*
   * One open question per sender per kind. A sender who writes every day
   * should not produce thirty identical review cards.
   */
  unique (mailbox, sender_address, kind, status)
);

create index if not exists email_review_items_pending_idx
  on email_review_items (mailbox, status, created_at desc);

-- ── Scan cursor ──────────────────────────────────────────────────────────

create table if not exists email_scan_state (
  mailbox text primary key,
  last_scanned_at timestamptz,
  last_run_at timestamptz,
  /* Counts from the last run, for the digest and for debugging. */
  last_result jsonb not null default '{}'::jsonb
);

-- ── RLS ──────────────────────────────────────────────────────────────────
--
-- Verdicts and scan state are machine bookkeeping written only by the cron
-- (service role, which bypasses RLS). They are readable by signed-in staff
-- because the review UI shows "why was this skipped", and carry no message
-- bodies - only an address, a classification and a reason.
--
-- Review items are scoped to the mailbox owner. Not to admins: the other
-- administrator has no business reading this mailbox's subject lines, and
-- "admin" is not the same claim as "this is my mail".

alter table email_sender_verdicts enable row level security;
alter table email_review_items   enable row level security;
alter table email_scan_state     enable row level security;

drop policy if exists email_sender_verdicts_read on email_sender_verdicts;
create policy email_sender_verdicts_read on email_sender_verdicts
  for select to authenticated using (true);

drop policy if exists email_scan_state_read on email_scan_state;
create policy email_scan_state_read on email_scan_state
  for select to authenticated using (true);

drop policy if exists email_review_items_read on email_review_items;
create policy email_review_items_read on email_review_items
  for select to authenticated
  using (lower(mailbox) = lower(auth.jwt() ->> 'email'));

-- Approving or rejecting is an update of status by the owner. The row's
-- substance (proposed contact, evidence) is not theirs to rewrite - only its
-- disposition - but PostgREST cannot express "these columns only", so the
-- API route is what restricts the patch to status. The policy keeps other
-- people out, which is the part that matters.
drop policy if exists email_review_items_resolve on email_review_items;
create policy email_review_items_resolve on email_review_items
  for update to authenticated
  using (lower(mailbox) = lower(auth.jwt() ->> 'email'))
  with check (lower(mailbox) = lower(auth.jwt() ->> 'email'));

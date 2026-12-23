-- Support agent: per-person writing voice, and a log of what it drafted.
--
-- Run this in the Supabase SQL editor. Until it exists the support agent
-- degrades the same way the mirror does: it logs that the table is missing
-- and the nightly digest still runs.
--
-- Neither table is readable by the browser. Both hold customer correspondence
-- - the question asked, the answer drafted - and the only path to either is a
-- server route that has already run denyUnlessEmployee(). RLS is on with no
-- policy, which means service role only.

-- ── How each person writes ───────────────────────────────────────────────
-- Rebuilt from their own sent mail, not hand-written. One row per mailbox,
-- replaced wholesale on each rebuild: a profile is a snapshot of how somebody
-- writes now, and merging an old one into a new one would average away a
-- change in style rather than follow it.
create table if not exists email_voice_profiles (
  mailbox     text primary key,
  profile     jsonb       not null,
  sampled     integer     not null default 0,
  built_at    timestamptz not null default now()
);

alter table email_voice_profiles enable row level security;

comment on column email_voice_profiles.sampled is
  'How many of their sent messages the profile was built from. A profile '
  'built from very few messages is a guess; the agent will not use one '
  'below the floor in lib/email-intel/voice.ts.';

-- ── What the agent drafted ───────────────────────────────────────────────
-- One row per thread, not per message. The unique constraint is what stops a
-- second draft appearing on a thread the agent has already answered: Graph
-- gives us a conversationId that survives subject-line edits, so a long
-- back-and-forth is one row that gets updated, not fifteen rows.
create table if not exists email_support_drafts (
  id              uuid        primary key default gen_random_uuid(),
  mailbox         text        not null,
  conversation_id text        not null,
  message_id      text        not null,
  graph_draft_id  text,
  customer_id     text,
  subject         text        not null,
  asked           text        not null,
  reply           text        not null,
  grounds         jsonb       not null default '[]'::jsonb,
  status          text        not null default 'drafted',
  created_at      timestamptz not null default now(),
  unique (mailbox, conversation_id)
);

alter table email_support_drafts enable row level security;

create index if not exists email_support_drafts_recent_idx
  on email_support_drafts (mailbox, created_at desc);

comment on column email_support_drafts.grounds is
  'The ERP facts the reply was built from, each with where it came from. A '
  'draft that cites nothing was not grounded in our data and should be read '
  'with that in mind.';

comment on column email_support_drafts.status is
  'drafted: a grounded answer, waiting in their Outlook Drafts folder. '
  'holding: an acknowledgement that answers nothing, because the ERP did not '
  'hold the answer - also waiting in Drafts. '
  'skipped: nobody was waiting on a reply, so none was written. '
  'sent: a person approved it and it went to the customer. '
  'discarded: a person rejected it; the Outlook draft was deleted. '
  'failed: Graph refused the draft; the text is still here. '
  'Deliberately no CHECK constraint - the lifecycle has grown twice already, '
  'and a constraint would have meant a migration each time for no gain.';

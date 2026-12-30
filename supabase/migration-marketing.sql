-- Marketing: social posts, and first emails to leads.
--
-- Run once in the Supabase SQL editor. Safe to re-run. Until it exists the
-- Marketing page says so and the daily job does nothing.
--
-- RLS is on with no policy, so only the service key reads or writes these.
-- The one path to them is a route that has already run requireAdmin().

create table if not exists marketing_posts (
  id           uuid primary key default gen_random_uuid(),
  -- One post a day. Unique, so two runs of the job can't both fill a day.
  post_date    date not null unique,
  scheduled_at timestamptz not null,
  theme        text not null default '',
  headline     text not null,
  subline      text not null default '',
  -- {"linkedin": "...", "facebook": "..."}: only the platforms it goes to.
  captions     jsonb not null default '{}'::jsonb,
  -- draft | approved | sending | scheduled | attention | published | skipped
  status       text not null default 'draft',
  -- One entry per platform: what Buffer called it and how it went.
  deliveries   jsonb not null default '[]'::jsonb,
  approved_by  text,
  approved_at  timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists marketing_posts_status_idx on marketing_posts (status, scheduled_at);
alter table marketing_posts enable row level security;

create table if not exists marketing_outreach (
  id           uuid primary key default gen_random_uuid(),
  lead_id      text not null,
  company      text not null,
  email        text not null,
  -- 1 is the first email, 2 and 3 are the follow-ups.
  step         int  not null default 1,
  subject      text not null,
  body         text not null,
  why          text not null default '',
  -- draft | sent | replied | opted_out | discarded
  status       text not null default 'draft',
  sent_at      timestamptz,
  sent_by      text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (lead_id, step)
);
create index if not exists marketing_outreach_status_idx on marketing_outreach (status, sent_at);
alter table marketing_outreach enable row level security;

-- A local copy of what the RingLogix API returns, so the list pages read our
-- own database instead of a PBX on the other side of the internet.
--
-- Before this, every page load went upstream. The only thing between the app
-- and RingLogix was a three-minute Map in lib/server-cache.ts, which on Vercel
-- lives inside one lambda: a second concurrent request, or the same user a
-- minute after the instance recycled, paid the full round trip again. So the
-- Devices page cost a live fetch of 1,144 devices essentially every time
-- somebody opened it, and when RingLogix was slow or down the page was empty.
--
-- One row per (object, scope) pair rather than fifteen bespoke tables. The
-- payloads are whatever shape the API returned, kept verbatim: the point is to
-- answer the same bytes faster, not to model somebody else's schema a second
-- time and have to migrate it whenever they add a field.
--
-- Run once in the Supabase SQL editor. Safe to re-run.

create table if not exists ringlogix_mirror (
  key        text primary key,          -- "dids" or "subscribers:277215" — object plus scope
  object     text not null,             -- "dids" — the family, so the cron can refresh one kind
  scope      text not null default '',  -- the domain this is for, '' when it is the whole fleet
  payload    jsonb not null,            -- exactly what the API returned
  row_count  integer,                   -- length when the payload is a list; null otherwise
  synced_at  timestamptz not null default now()
);

create index if not exists ringlogix_mirror_object_idx on ringlogix_mirror (object);
create index if not exists ringlogix_mirror_synced_idx on ringlogix_mirror (synced_at);

-- No policy, deliberately.
--
-- RLS on with nothing granted means the anon and authenticated keys cannot
-- read this table at all; only the service role can, and that key never
-- reaches a browser. Every path to this data therefore runs through the API
-- routes, which call denyUnlessEmployee() first.
--
-- ringlogix_customers next door does grant authenticated read, because the
-- customer list is read straight from the browser. This table holds every
-- customer's extensions, phone numbers and registered devices — a different
-- thing to leave open to anyone holding a signed-in session.
alter table ringlogix_mirror enable row level security;

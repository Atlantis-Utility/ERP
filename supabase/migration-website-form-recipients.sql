-- Who hears about a website form.
--
-- Every contact form on atlantisutility.com goes to customers@, and that
-- inbox is busy enough that a new enquiry can sit unseen. The website also
-- sends a short "new submission" alert to the people listed here, so they
-- know one came in. Admins add and remove people in Settings > Website forms
-- without anyone touching the website or redeploying it.
--
-- The website reads the list through /api/website-forms/recipients with a
-- shared secret (WEBSITE_FORM_SECRET); if the ERP can't be reached it falls
-- back to its own CONTACT_NOTIFY_EMAILS.
--
-- Read and written only by the service role inside the admin routes, so
-- there is no browser policy: RLS on with no policies denies everyone else.
--
-- Run once in the Supabase SQL editor. Safe to re-run.

create table if not exists public.website_form_recipients (
  id          uuid primary key default gen_random_uuid(),
  email       text not null,
  name        text not null default '',
  active      boolean not null default true,
  created_by  text not null default '',
  created_at  timestamptz not null default now()
);

create unique index if not exists website_form_recipients_email_idx
  on public.website_form_recipients (lower(email));

alter table public.website_form_recipients enable row level security;

-- The two admins who asked for the alert first.
insert into public.website_form_recipients (email, name, created_by)
values
  ('yash.h@atlantisutility.com', 'Yash', 'migration'),
  ('bs@atlantisutility.com',     '',     'migration')
on conflict do nothing;

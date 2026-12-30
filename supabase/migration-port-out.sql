-- Port-out and cancellation requests: one row from the customer's email to
-- the record that leaves with their numbers.
--
-- Run this in the Supabase SQL editor. Until it exists the support agent
-- degrades the way the mirror does: it logs that the table is missing and
-- everything else - the nightly digest, the drafts, the calendar texts -
-- carries on.
--
-- Not readable by the browser. A row holds a customer's port-out PIN, which
-- is the credential another carrier accepts as permission to take their
-- numbers; anyone holding it can move the numbers away. RLS is on with no
-- policy, which means service role only, and the only path in is a server
-- route that has already run denyUnlessEmployee().

-- ── The request ──────────────────────────────────────────────────────────
-- One row per thread, keyed on the Graph conversationId the same way the
-- support drafts are: a customer who writes three times about the same
-- cancellation gets one request, not three. The state column is the whole
-- lifecycle, and nothing moves between states without a person approving it
-- on the Review page.
create table if not exists port_out_requests (
  id                 uuid        primary key default gen_random_uuid(),

  -- Where it came from.
  mailbox            text        not null,
  conversation_id    text        not null,
  message_id         text        not null,
  subject            text        not null,
  requester_email    text        not null,
  requester_name     text,
  asked              text        not null,

  -- Who it is about. customer_id may be null: the agent raises the request
  -- even when it cannot place the sender, because a port-out we failed to
  -- match is exactly the one a person needs to look at.
  customer_id        text,
  customer_name      text,

  -- What kind of request. A cancellation with no numbers leaving skips the
  -- carrier and the record entirely and finishes at form_signed.
  kind               text        not null default 'port_out',
  state              text        not null default 'awaiting_form_approval',

  -- Who it goes to. Pre-filled with the requester and editable on the card,
  -- because the person asking is usually the authorized contact and the only
  -- people who know whether they are are the two who read the mail.
  recipient_email    text,
  recipient_name     text,

  -- The cancellation form, as a row in the CPQ's own forms table.
  form_id            text,
  form_sent_at       timestamptz,
  form_signed_at     timestamptz,

  -- The carrier. lnp_mailbox records whose mailbox it went from, because
  -- RingLogix replies to whoever asked and that is the mailbox the webhook
  -- has to watch for the answer.
  lnp_mailbox        text,
  lnp_sent_at        timestamptz,
  lnp_message_id     text,

  -- What came back. The PIN is per request, never per account: RingLogix
  -- issues a fresh one each time, so this is not a field to reuse.
  pin                text,
  dids               text[],
  pin_received_at    timestamptz,

  -- The record that carries the PIN out.
  csr_form_id        text,
  csr_sent_at        timestamptz,

  -- Who said yes, by employee name, to match assignees elsewhere.
  form_approved_by   text,
  form_approved_at   timestamptz,
  csr_approved_by    text,
  csr_approved_at    timestamptz,

  -- Why it stopped, when it stopped.
  declined_by        text,
  declined_reason    text,

  notes              text,
  data               jsonb       not null default '{}'::jsonb,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),

  unique (mailbox, conversation_id)
);

alter table port_out_requests enable row level security;

create index if not exists port_out_requests_open_idx
  on port_out_requests (state, created_at desc);

create index if not exists port_out_requests_customer_idx
  on port_out_requests (customer_id)
  where customer_id is not null;

-- The carrier's reply arrives in whichever mailbox sent the request, and the
-- webhook has to find the right row from it quickly.
create index if not exists port_out_requests_lnp_idx
  on port_out_requests (lnp_mailbox, state)
  where lnp_mailbox is not null;

comment on column port_out_requests.state is
  'awaiting_form_approval: raised by the agent, waiting for a person on the '
  'Review page. Nothing has left the building. '
  'form_sent: approved; the cancellation form went to the recipient and, for '
  'a port-out, the PIN request went to the carrier. '
  'awaiting_lnp: the form is signed and the carrier has not answered. '
  'pin_received: the carrier replied; the PIN and the numbers are stored. '
  'awaiting_csr_approval: the record is ready and needs the second approval. '
  'This is the gate that matters - the PIN leaves here. '
  'csr_sent: the record went to the recipient. Done. '
  'declined: a person said no; declined_reason says why. '
  'No CHECK constraint, deliberately. The support draft lifecycle grew twice '
  'and a constraint would have meant a migration each time for no gain.';

comment on column port_out_requests.kind is
  'port_out: numbers are moving to another carrier, so this runs the whole '
  'length - form, PIN request, record. '
  'cancellation: a service is ending with no numbers leaving. The carrier and '
  'the record are skipped; it finishes when the form comes back signed.';

comment on column port_out_requests.pin is
  'The port-out PIN. Treat this as a credential: whoever holds it can move '
  'the customer numbers to another carrier. It is why the record needs its '
  'own approval rather than riding on the one that sent the form, and why '
  'this table has no RLS policy.';

comment on column port_out_requests.recipient_email is
  'Where the form and the record are sent. Pre-filled with the requester and '
  'changed by whoever approves. There is no stored authorized-contact field '
  'to check it against, by decision: the two people who read this mail know '
  'these customers, and a column would have gone stale.';

comment on column port_out_requests.customer_id is
  'Null means the agent could not place the sender. The request is still '
  'raised - an unmatched port-out is the one most worth a person looking at, '
  'not the one to drop.';

-- ── Keep updated_at honest ───────────────────────────────────────────────
create or replace function port_out_requests_touch()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists port_out_requests_touch on port_out_requests;
create trigger port_out_requests_touch
  before update on port_out_requests
  for each row execute function port_out_requests_touch();

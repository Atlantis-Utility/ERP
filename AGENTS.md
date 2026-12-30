<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# Atlantis ERP

## One design system

`app/globals.css` carries the same design system as the portal (`../SMS`,
`app/globals.css`) and the website (`altantis`, `src/styles/tokens.css`):
Manrope for text, LINE Seed (`font-display`) for page titles and the
wordmark, a warm off-white page, and the Atlantis orange `#df3700`
(`text-brand-strong` for orange text on a tint or on small type).

Use the colour tokens — `bg-surface`, `bg-canvas`, `text-fg`,
`text-fg-muted`, `text-fg-subtle`, `border-line`, `bg-brand`,
`bg-tint-*`/`text-ink-*` — and the building blocks `.btn` (+
`btn-primary|secondary|tinted|ghost|plain|danger`, `btn-sm`, `btn-icon`),
`.input`, `.field-label`, `.card`, `.segmented`, `.badge` (+ `badge-*`),
`.section-title`. They switch with dark mode by themselves.

**Never write a hex class (`bg-[#fafafa]`, `text-[#999]`) or `bg-white` in
new markup.** The pages written before the design system are full of them,
and the compatibility layer at the bottom of `globals.css` maps each one
onto the token that now carries its meaning — including the old `#0070f3`
accent, which is the brand orange now. That layer is there to keep old
pages honest, not as a palette to add to: a shade it doesn't list renders
as itself and breaks the dark theme silently.

## Page access is a list on the employee record

`lib/nav-pages.ts` is the permission surface, `components/layout/Sidebar.tsx`
is the menu, and they are separate — a page in one and not the other either
has no link or is reachable with no grant. Both need the entry.

Worse, the grant list is stored per person (`employees.data.access`), so a
page added to both is still invisible to everyone whose record has a list:
no nav link, and the URL renders the 404. Administrators are not exempt —
only somebody with no list at all sees everything. After adding a page,
tick it in Edit Profile for whoever needs it, or it ships unreachable.

## What a person sees is set in Edit Profile, by administrators

The same rules as the portal (`docs` there: its AGENTS.md), kept in step:

- **Messages access** (`data.messagesScope`, `lib/messages/scope.ts`):
  all, selected company numbers plus their own colleague chats, or
  colleagues only. Enforced in every `/api/ringlogix/messages/*` route
  through `lib/messages/scope-server.ts`; a limited person only ever sees
  the company's own domain. Their extension is saved inside the scope
  (it comes from the portal's `phone_extensions`), because colleague chats
  are told apart by it.
- **Texting number**: picking one routes the number's texts to their
  extension in the phone system. The ERP has no phone-system writes, so
  `/api/messages/numbers` forwards to the portal (`lib/portal-assistant.ts`),
  which logs it and can undo it.
- **AI** (`data.aiAccess`, `lib/ai-access.ts`): the Ask assistant's
  abilities, sent to the portal on every pass-through as `x-ai-access` (the
  portal only ever narrows), Marketing writing (checked by the Marketing
  routes), and the AI Leads / Support Agent tickboxes, which are the page
  grants themselves.
- **Dashboard headline numbers** are opt-outs (`-kpi-overdue` in
  `data.dashboard`).
- **Notes** are readable only by their author and recipients, and the
  **Vault** lists only your own and shared entries, administrators
  included; "Recover a vault" shows someone else's and is written to the
  vault audit log (`recover_view`).
- `employees_guard_access_fields` (migration-private-and-scopes.sql) stops
  anyone but an administrator changing these fields on their own row.

## Tasks are private, in two places that must agree

A task is visible to you only if it is a **ticket card** (`ticket-*` id, or
`type: "ticket"` — triage is shared work), or it is **assigned to** you,
**created by** you, **shared with** you (`data.sharedWith`, employee
names), or you were **on the email** it came from (`data.participants`,
company addresses). That last one is read-only; the rest can edit.

**Administrators get no bypass here.** Every other access control in this
app widens for an Administrator; this one does not, because both admins are
ordinary people with their own boards. Do not add `erp_is_admin()` back to
the tasks policies.

The rule is written twice — `supabase/migration-task-visibility.sql` (what
is enforced) and `lib/visibility.ts` (`canSeeTask` / `canEditTask` /
`isMyTask`, what is rendered). They must stay clause for clause identical
or the board will show a card the database refuses to return, or hide one
it would have allowed. `isMyTask` is the narrow one for personal panels
("Your work", Today's Schedule): no ticket clause, no participants, no
admin bypass.

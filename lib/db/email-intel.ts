import type { SupabaseClient } from "@supabase/supabase-js";
import type { KanbanCard } from "@/components/tasks/AddTaskDrawer";

/**
 * Storage for the mailbox analysis.
 *
 * Server-only, and written with the service-role client: the nightly run has
 * no signed-in user, so there is no `auth.uid()` for a policy to check. The
 * policies in supabase/migration-email-intel.sql exist for the reading side -
 * the review page - not for this.
 */

const VERDICTS = "email_sender_verdicts";
const REVIEW = "email_review_items";
const STATE = "email_scan_state";
const PROFILES = "customer_profiles";
const TASKS = "tasks";

// ── Scan cursor ──────────────────────────────────────────────────────────

export interface ScanState {
  mailbox: string;
  lastScannedAt: string | null;
  lastRunAt: string | null;
  lastResult: Record<string, unknown>;
}

export async function getScanState(sb: SupabaseClient, mailbox: string): Promise<ScanState | null> {
  const { data, error } = await sb.from(STATE).select("*").eq("mailbox", mailbox).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return {
    mailbox: data.mailbox as string,
    lastScannedAt: (data.last_scanned_at as string) ?? null,
    lastRunAt: (data.last_run_at as string) ?? null,
    lastResult: (data.last_result as Record<string, unknown>) ?? {},
  };
}

export async function setScanState(
  sb: SupabaseClient,
  mailbox: string,
  patch: { lastScannedAt?: string; lastResult?: Record<string, unknown> },
): Promise<void> {
  const { error } = await sb.from(STATE).upsert(
    {
      mailbox,
      ...(patch.lastScannedAt ? { last_scanned_at: patch.lastScannedAt } : {}),
      last_run_at: new Date().toISOString(),
      ...(patch.lastResult ? { last_result: patch.lastResult } : {}),
    },
    { onConflict: "mailbox" },
  );
  if (error) throw error;
}

// ── Sender verdicts ──────────────────────────────────────────────────────

export type VerdictKind = "contact" | "automated" | "internal" | "vendor" | "unknown";

export interface StoredVerdict {
  address: string;
  displayName: string;
  domain: string;
  kind: VerdictKind;
  customerId: string | null;
  customerName: string | null;
  confidence: "high" | "low";
  decidedBy: "rules" | "claude" | "human";
  reason: string;
  messageCount: number;
}

function verdictFromRow(row: Record<string, unknown>): StoredVerdict {
  return {
    address: row.address as string,
    displayName: (row.display_name as string) ?? "",
    domain: (row.domain as string) ?? "",
    kind: row.kind as VerdictKind,
    customerId: (row.customer_id as string) ?? null,
    customerName: (row.customer_name as string) ?? null,
    confidence: (row.confidence as "high" | "low") ?? "low",
    decidedBy: (row.decided_by as StoredVerdict["decidedBy"]) ?? "rules",
    reason: (row.reason as string) ?? "",
    messageCount: (row.message_count as number) ?? 0,
  };
}

/** Every verdict we already hold, keyed by address. */
export async function getAllVerdicts(sb: SupabaseClient): Promise<Map<string, StoredVerdict>> {
  const out = new Map<string, StoredVerdict>();
  // Paged: PostgREST truncates a plain select at 1000 rows and a mailbox
  // crosses that inside a year, at which point the oldest verdicts would
  // quietly stop counting as known and be re-classified for money.
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb
      .from(VERDICTS)
      .select("*")
      .order("address", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw error;
    for (const row of data ?? []) {
      const v = verdictFromRow(row);
      out.set(v.address, v);
    }
    if (!data || data.length < PAGE) break;
  }
  return out;
}

export async function upsertVerdict(sb: SupabaseClient, v: StoredVerdict): Promise<void> {
  const { error } = await sb.from(VERDICTS).upsert(
    {
      address: v.address,
      display_name: v.displayName,
      domain: v.domain,
      kind: v.kind,
      customer_id: v.customerId,
      customer_name: v.customerName,
      confidence: v.confidence,
      decided_by: v.decidedBy,
      reason: v.reason,
      message_count: v.messageCount,
      last_seen_at: new Date().toISOString(),
      decided_at: new Date().toISOString(),
    },
    { onConflict: "address" },
  );
  if (error) throw error;
}

/** Bump the sighting counters without touching a decision already made. */
export async function touchVerdicts(
  sb: SupabaseClient,
  counts: Map<string, number>,
  existing: Map<string, StoredVerdict>,
): Promise<void> {
  const rows = [...counts.entries()]
    .filter(([addr]) => existing.has(addr))
    .map(([addr, n]) => ({
      address: addr,
      // Carry every not-null column: an upsert writes a whole row, and
      // leaving these out would reset a decision to its column default.
      domain: existing.get(addr)!.domain,
      kind: existing.get(addr)!.kind,
      decided_by: existing.get(addr)!.decidedBy,
      message_count: (existing.get(addr)!.messageCount ?? 0) + n,
      last_seen_at: new Date().toISOString(),
    }));
  if (rows.length === 0) return;
  const { error } = await sb.from(VERDICTS).upsert(rows, { onConflict: "address" });
  if (error) throw error;
}

// ── Review queue ─────────────────────────────────────────────────────────

export type ReviewKind = "contact_add" | "contact_update" | "customer_unknown";
export type ReviewStatus = "pending" | "approved" | "rejected";

export interface ProposedContact {
  name: string;
  email: string;
  phone: string;
  designation: string;
}

export interface ReviewItem {
  id: string;
  mailbox: string;
  kind: ReviewKind;
  status: ReviewStatus;
  senderAddress: string;
  customerId: string | null;
  customerName: string | null;
  proposed: ProposedContact;
  evidence: { subject?: string; receivedAt?: string; messageId?: string; reason?: string };
  confidence: "high" | "low";
  createdAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
}

export function reviewFromRow(row: Record<string, unknown>): ReviewItem {
  const proposed = (row.proposed as Partial<ProposedContact>) ?? {};
  return {
    id: row.id as string,
    mailbox: row.mailbox as string,
    kind: row.kind as ReviewKind,
    status: row.status as ReviewStatus,
    senderAddress: row.sender_address as string,
    customerId: (row.customer_id as string) ?? null,
    customerName: (row.customer_name as string) ?? null,
    proposed: {
      name: proposed.name ?? "",
      email: proposed.email ?? "",
      phone: proposed.phone ?? "",
      designation: proposed.designation ?? "",
    },
    evidence: (row.evidence as ReviewItem["evidence"]) ?? {},
    confidence: (row.confidence as "high" | "low") ?? "low",
    createdAt: row.created_at as string,
    resolvedAt: (row.resolved_at as string) ?? null,
    resolvedBy: (row.resolved_by as string) ?? null,
  };
}

/**
 * Queue something for a human, unless the same question is already open.
 *
 * The unique index does the deduping, so a sender who writes daily produces
 * one card rather than thirty. A duplicate is a no-op, not an error.
 */
export async function queueReviewItem(
  sb: SupabaseClient,
  item: Omit<ReviewItem, "id" | "status" | "createdAt" | "resolvedAt" | "resolvedBy">,
): Promise<boolean> {
  const { error } = await sb.from(REVIEW).insert({
    mailbox: item.mailbox,
    kind: item.kind,
    status: "pending",
    sender_address: item.senderAddress,
    customer_id: item.customerId,
    customer_name: item.customerName,
    proposed: item.proposed,
    evidence: item.evidence,
    confidence: item.confidence,
  });
  if (error) {
    if (error.code === "23505") return false; // already queued
    throw error;
  }
  return true;
}

export async function getReviewItem(sb: SupabaseClient, id: string): Promise<ReviewItem | null> {
  const { data, error } = await sb.from(REVIEW).select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  return data ? reviewFromRow(data) : null;
}

export async function resolveReviewItem(
  sb: SupabaseClient,
  id: string,
  status: Exclude<ReviewStatus, "pending">,
  resolvedBy: string,
): Promise<void> {
  const { error } = await sb
    .from(REVIEW)
    .update({ status, resolved_at: new Date().toISOString(), resolved_by: resolvedBy })
    .eq("id", id);
  if (error) throw error;
}

// ── Writing a contact onto a customer ────────────────────────────────────

/**
 * Append a contact to a customer's profile overlay.
 *
 * Read-modify-write on a jsonb array, which is not atomic. Acceptable here
 * and nowhere near a hot path: the only writers are a once-a-night job and a
 * person clicking Approve, and the duplicate guard below means the losing
 * side of a race re-adds nothing.
 */
export async function addContactToCustomer(
  sb: SupabaseClient,
  customerId: string,
  contact: ProposedContact,
  by: string,
): Promise<{ added: boolean; reason?: string }> {
  const email = contact.email.toLowerCase().trim();
  if (!email) return { added: false, reason: "no email" };

  const { data, error } = await sb
    .from(PROFILES)
    .select("customer_id, contacts")
    .eq("customer_id", customerId)
    .maybeSingle();
  if (error) throw error;

  const existing = ((data?.contacts as Record<string, unknown>[]) ?? []).slice();
  if (existing.some((c) => String(c.email ?? "").toLowerCase().trim() === email)) {
    return { added: false, reason: "already on this customer" };
  }

  existing.push({
    id: crypto.randomUUID(),
    name: contact.name || email.split("@")[0],
    designation: contact.designation || "",
    email,
    phone: contact.phone || "",
  });

  const { error: writeErr } = await sb.from(PROFILES).upsert(
    {
      customer_id: customerId,
      contacts: existing,
      updated_at: new Date().toISOString(),
      updated_by: by,
    },
    { onConflict: "customer_id" },
  );
  if (writeErr) throw writeErr;
  return { added: true };
}

// ── Tasks ────────────────────────────────────────────────────────────────

/**
 * Put a card on the board from the server.
 *
 * Everything else writes tasks from the browser through lib/db/tasks.ts,
 * which is a client module. Upsert by id so a re-run replaces the day's
 * digest rather than stacking a second copy of it.
 */
export async function upsertTaskCard(sb: SupabaseClient, card: KanbanCard): Promise<void> {
  const { error } = await sb
    .from(TASKS)
    .upsert({ id: card.id, due_date: card.dueDate || null, data: card }, { onConflict: "id" });
  if (error) throw error;
}

export async function taskExists(sb: SupabaseClient, id: string): Promise<boolean> {
  const { data, error } = await sb.from(TASKS).select("id").eq("id", id).maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

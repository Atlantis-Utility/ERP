import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * A port-out or cancellation request, from the customer's email to the record
 * that leaves with their numbers.
 *
 * Read the table comment in supabase/migration-port-out.sql before changing
 * anything here: a row holds the port-out PIN, so it is service-role only and
 * never reaches the browser whole. The Review page is served a redacted view
 * (`toCard`), which is the only shape the client ever sees.
 */
export type PortOutKind = "port_out" | "cancellation";

/**
 * The lifecycle. Nothing moves between states on its own except
 * `awaiting_lnp -> pin_received`, which is the carrier's reply landing; every
 * other transition is a person clicking approve.
 */
export type PortOutState =
  | "awaiting_form_approval"
  | "form_sent"
  | "awaiting_lnp"
  | "pin_received"
  | "awaiting_csr_approval"
  | "csr_sent"
  /** A cancellation with no numbers leaving: done once the form is back. */
  | "closed"
  | "declined";

export interface PortOutRequest {
  id: string;
  mailbox: string;
  conversationId: string;
  messageId: string;
  subject: string;
  requesterEmail: string;
  requesterName: string | null;
  asked: string;
  customerId: string | null;
  customerName: string | null;
  kind: PortOutKind;
  state: PortOutState;
  recipientEmail: string | null;
  recipientName: string | null;
  formId: string | null;
  formSentAt: string | null;
  formSignedAt: string | null;
  lnpMailbox: string | null;
  lnpSentAt: string | null;
  lnpMessageId: string | null;
  /** The credential. Never sent to the browser - see `toCard`. */
  pin: string | null;
  dids: string[];
  pinReceivedAt: string | null;
  csrFormId: string | null;
  csrSentAt: string | null;
  formApprovedBy: string | null;
  formApprovedAt: string | null;
  csrApprovedBy: string | null;
  csrApprovedAt: string | null;
  declinedBy: string | null;
  declinedReason: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * What the Review page is allowed to see.
 *
 * The PIN is reduced to "we have one" and the DIDs to a count. A reviewer
 * approving the record does not need to read the credential to decide, and a
 * value that never reaches the browser cannot leak from it.
 */
export interface PortOutCard
  extends Omit<PortOutRequest, "pin" | "dids"> {
  hasPin: boolean;
  didCount: number;
}

export function toCard(r: PortOutRequest): PortOutCard {
  const { pin, dids, ...rest } = r;
  return { ...rest, hasPin: Boolean(pin), didCount: dids.length };
}

function fromRow(row: Record<string, unknown>): PortOutRequest {
  const s = (k: string) => (row[k] == null ? null : String(row[k]));
  return {
    id: String(row.id),
    mailbox: String(row.mailbox),
    conversationId: String(row.conversation_id),
    messageId: String(row.message_id),
    subject: String(row.subject ?? ""),
    requesterEmail: String(row.requester_email),
    requesterName: s("requester_name"),
    asked: String(row.asked ?? ""),
    customerId: s("customer_id"),
    customerName: s("customer_name"),
    kind: (row.kind === "cancellation" ? "cancellation" : "port_out") as PortOutKind,
    state: String(row.state) as PortOutState,
    recipientEmail: s("recipient_email"),
    recipientName: s("recipient_name"),
    formId: s("form_id"),
    formSentAt: s("form_sent_at"),
    formSignedAt: s("form_signed_at"),
    lnpMailbox: s("lnp_mailbox"),
    lnpSentAt: s("lnp_sent_at"),
    lnpMessageId: s("lnp_message_id"),
    pin: s("pin"),
    dids: Array.isArray(row.dids) ? (row.dids as unknown[]).map(String) : [],
    pinReceivedAt: s("pin_received_at"),
    csrFormId: s("csr_form_id"),
    csrSentAt: s("csr_sent_at"),
    formApprovedBy: s("form_approved_by"),
    formApprovedAt: s("form_approved_at"),
    csrApprovedBy: s("csr_approved_by"),
    csrApprovedAt: s("csr_approved_at"),
    declinedBy: s("declined_by"),
    declinedReason: s("declined_reason"),
    notes: s("notes"),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

/** True when the table has not been migrated yet. */
export function isMissingTable(message: string): boolean {
  return /relation .*port_out_requests.* does not exist|could not find the table/i.test(message);
}

/**
 * Raise a request, or leave the existing one alone.
 *
 * Keyed on (mailbox, conversation_id): a customer who writes three times
 * about the same cancellation gets one request, not three, and a reply on a
 * thread we have already approved never reopens it.
 */
export async function raiseRequest(
  sb: SupabaseClient,
  row: {
    mailbox: string;
    conversationId: string;
    messageId: string;
    subject: string;
    requesterEmail: string;
    requesterName: string | null;
    asked: string;
    customerId: string | null;
    customerName: string | null;
    kind: PortOutKind;
    recipientEmail: string | null;
    recipientName: string | null;
  },
): Promise<{ created: boolean; id: string | null; error: string | null }> {
  const existing = await sb
    .from("port_out_requests")
    .select("id")
    .eq("mailbox", row.mailbox)
    .eq("conversation_id", row.conversationId)
    .maybeSingle();
  if (existing.error) return { created: false, id: null, error: existing.error.message };
  if (existing.data) return { created: false, id: String(existing.data.id), error: null };

  const ins = await sb
    .from("port_out_requests")
    .insert({
      mailbox: row.mailbox,
      conversation_id: row.conversationId,
      message_id: row.messageId,
      subject: row.subject,
      requester_email: row.requesterEmail,
      requester_name: row.requesterName,
      asked: row.asked,
      customer_id: row.customerId,
      customer_name: row.customerName,
      kind: row.kind,
      state: "awaiting_form_approval",
      recipient_email: row.recipientEmail,
      recipient_name: row.recipientName,
    })
    .select("id")
    .single();
  if (ins.error) return { created: false, id: null, error: ins.error.message };
  return { created: true, id: String(ins.data.id), error: null };
}

export async function getRequest(sb: SupabaseClient, id: string): Promise<PortOutRequest | null> {
  const { data, error } = await sb.from("port_out_requests").select("*").eq("id", id).maybeSingle();
  if (error || !data) return null;
  return fromRow(data as Record<string, unknown>);
}

/** Every request still in play, newest first. Declined and sent rows last. */
export async function listRequests(sb: SupabaseClient): Promise<PortOutRequest[]> {
  const { data, error } = await sb
    .from("port_out_requests")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(200);
  if (error || !data) return [];
  return (data as Record<string, unknown>[]).map(fromRow);
}

/** Rows the carrier might be replying to, for the webhook to match against. */
export async function awaitingLnp(sb: SupabaseClient): Promise<PortOutRequest[]> {
  const { data } = await sb.from("port_out_requests").select("*").eq("state", "awaiting_lnp").limit(50);
  return ((data ?? []) as Record<string, unknown>[]).map(fromRow);
}

export async function patchRequest(
  sb: SupabaseClient,
  id: string,
  patch: Record<string, unknown>,
): Promise<string | null> {
  const { error } = await sb.from("port_out_requests").update(patch).eq("id", id);
  return error ? error.message : null;
}

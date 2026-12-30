import "server-only";

import { createClient } from "@supabase/supabase-js";

import { cancellationFormEmail, csrEmail, lnpPinRequest } from "@/lib/port-out/copy";
import { cancellationForm, customerServiceRecord } from "@/lib/port-out/documents";
import { getRequest, patchRequest, type PortOutRequest } from "@/lib/db/port-out";
import { sendMail } from "@/lib/microsoft/graph";

/**
 * The four things a person can do to a port-out request.
 *
 * Every one of them is irreversible in the way email is irreversible, so each
 * is written to be hard to reach by accident: the state is checked before the
 * send, not after, and a request already past that step refuses rather than
 * sending twice.
 */

/** The mailbox customer-facing documents go out from. */
const TICKET_MAILBOX = process.env.PORT_OUT_FROM_MAILBOX?.trim() || "ticket@atlantisutility.com";

/** Where a port-out PIN is asked for. */
const LNP_ADDRESS = process.env.RINGLOGIX_LNP_EMAIL?.trim() || "lnp@ringlogix.com";

function db() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  });
}

export class PortOutError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

const firstName = (full: string | null, fallbackEmail: string): string => {
  const n = (full ?? "").trim().split(/\s+/)[0];
  if (n && /^[A-Za-z][A-Za-z'’-]{1,}$/.test(n)) return n;
  const local = fallbackEmail.split("@")[0]?.split(/[._-]/)[0] ?? "";
  return local ? local[0].toUpperCase() + local.slice(1) : "there";
};

/** What we know about the customer, for filling the documents in. */
async function customerDetail(
  customerId: string | null,
): Promise<{ address: string; phone: string; email: string }> {
  const blank = { address: "", phone: "", email: "" };
  if (!customerId) return blank;
  const sb = db();
  const [profile, account] = await Promise.all([
    sb.from("customer_profiles").select("address, contacts").eq("customer_id", customerId).maybeSingle(),
    sb.from("ringlogix_customers").select("phone, email").eq("id", customerId).maybeSingle(),
  ]);
  const contacts = (profile.data?.contacts ?? []) as { email?: string; phone?: string }[];
  return {
    address: String(profile.data?.address ?? ""),
    phone: String(account.data?.phone ?? contacts[0]?.phone ?? ""),
    email: String(account.data?.email ?? contacts[0]?.email ?? ""),
  };
}

async function load(id: string, wanted: PortOutRequest["state"][]): Promise<PortOutRequest> {
  const r = await getRequest(db(), id);
  if (!r) throw new PortOutError("No such request", 404);
  if (!wanted.includes(r.state)) {
    throw new PortOutError(`This request is at "${r.state}" and cannot take that step`, 409);
  }
  return r;
}

/* ─────────────────── 1. the cancellation form goes out ──────────────────── */

/**
 * Approve the form. It goes to the recipient on the card, from ticket@.
 *
 * `recipientEmail` may be overridden here because the card lets a reviewer
 * change it: the agent pre-fills whoever wrote in, and the two people who
 * know whether that is the authorized contact are the ones reading the mail.
 */
export async function approveForm(
  id: string,
  approver: { name: string; email: string },
  override?: { recipientEmail?: string; recipientName?: string },
): Promise<{ sentTo: string }> {
  const r = await load(id, ["awaiting_form_approval"]);

  const to = (override?.recipientEmail ?? r.recipientEmail ?? r.requesterEmail).trim().toLowerCase();
  const toName = override?.recipientName ?? r.recipientName ?? r.requesterName ?? "";
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) throw new PortOutError("That is not an email address");

  const customerName = r.customerName ?? "your account";
  const detail = await customerDetail(r.customerId);

  const pdf = await cancellationForm({
    customerName,
    address: detail.address,
    email: to,
    phone: detail.phone,
  });

  const mail = cancellationFormEmail({
    contactFirstName: firstName(toName, to),
    customerName,
  });

  await sendMail({
    mailbox: TICKET_MAILBOX,
    to: [{ address: to, name: toName || undefined }],
    subject: mail.subject,
    body: mail.body,
    attachments: [
      { name: "Atlantis Utility - Service Cancellation Form.pdf", contentType: "application/pdf", bytes: pdf },
    ],
  });

  const err = await patchRequest(db(), id, {
    state: "form_sent",
    recipient_email: to,
    recipient_name: toName || null,
    form_sent_at: new Date().toISOString(),
    form_approved_by: approver.name,
    form_approved_at: new Date().toISOString(),
  });
  // The mail has gone. A failed write here must not read as a failed send,
  // or somebody will click approve again and the customer gets two.
  if (err) throw new PortOutError(`Sent, but the record did not update: ${err}`, 500);

  return { sentTo: to };
}

/* ─────────────────── 2. the carrier is asked for the PIN ────────────────── */

/**
 * The signed form is back, so ask RingLogix for the PIN.
 *
 * Sent from the approver's own mailbox, not from ticket@: RingLogix replies
 * to whoever asked, and the reply carries the PIN, so it has to land
 * somewhere a person is watching. A cancellation with no numbers leaving
 * never reaches this step.
 */
export async function requestPin(
  id: string,
  approver: { name: string; email: string },
): Promise<{ sentFrom: string }> {
  const r = await load(id, ["form_sent"]);
  if (r.kind !== "port_out") {
    throw new PortOutError("Nothing is porting on this request, so there is no PIN to ask for");
  }
  if (!approver.email) throw new PortOutError("Your account has no mailbox to send from", 403);

  const customerName = r.customerName;
  if (!customerName) {
    throw new PortOutError("Name the customer on this request first - the carrier needs it to find the account");
  }

  const mail = lnpPinRequest({ customerName, senderFirstName: firstName(approver.name, approver.email) });

  await sendMail({
    mailbox: approver.email,
    to: [{ address: LNP_ADDRESS }],
    subject: mail.subject,
    body: mail.body,
  });

  const now = new Date().toISOString();
  const err = await patchRequest(db(), id, {
    state: "awaiting_lnp",
    form_signed_at: now,
    lnp_mailbox: approver.email.toLowerCase(),
    lnp_sent_at: now,
  });
  if (err) throw new PortOutError(`Sent, but the record did not update: ${err}`, 500);

  return { sentFrom: approver.email };
}

/* ─────────────────── 3. the record goes out with the PIN ────────────────── */

/**
 * Approve the CSR. The second gate, and the one that matters.
 *
 * The attachment carries the port-out PIN, which is what another carrier
 * accepts as permission to take the numbers. Days can pass between the first
 * approval and this one, so it asks again rather than riding on the first.
 */
export async function approveCsr(
  id: string,
  approver: { name: string; email: string },
): Promise<{ sentTo: string; numbers: number }> {
  const r = await load(id, ["pin_received", "awaiting_csr_approval"]);

  const to = (r.recipientEmail ?? r.requesterEmail).trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) throw new PortOutError("That is not an email address");
  if (!r.pin) throw new PortOutError("There is no PIN on this request yet");

  const customerName = r.customerName ?? "";
  if (!customerName) throw new PortOutError("Name the customer on this request before sending the record");
  const detail = await customerDetail(r.customerId);

  const numbers = (r.dids.length ? r.dids : [""]).map((n) => ({
    customer: customerName,
    number: n,
    pin: r.pin as string,
  }));

  const pdf = await customerServiceRecord({
    customerName,
    address: detail.address,
    contactName: r.recipientName ?? r.requesterName ?? "",
    contactPhone: detail.phone,
    contactEmail: to,
    numbers,
  });

  const mail = csrEmail({ contactFirstName: firstName(r.recipientName ?? r.requesterName, to), customerName });

  await sendMail({
    mailbox: TICKET_MAILBOX,
    to: [{ address: to, name: r.recipientName ?? undefined }],
    subject: mail.subject,
    body: mail.body,
    attachments: [
      { name: `Atlantis Utility - CSR - ${customerName}.pdf`, contentType: "application/pdf", bytes: pdf },
    ],
  });

  const now = new Date().toISOString();
  const err = await patchRequest(db(), id, {
    state: "csr_sent",
    csr_sent_at: now,
    csr_approved_by: approver.name,
    csr_approved_at: now,
  });
  if (err) throw new PortOutError(`Sent, but the record did not update: ${err}`, 500);

  return { sentTo: to, numbers: r.dids.length };
}

/* ─────────────────────────── 4. and declining ───────────────────────────── */

/** Close a request without sending anything. Nothing leaves the building. */
export async function decline(
  id: string,
  approver: { name: string },
  reason: string,
): Promise<void> {
  const r = await getRequest(db(), id);
  if (!r) throw new PortOutError("No such request", 404);
  if (r.state === "csr_sent") throw new PortOutError("The record has already gone out", 409);

  const err = await patchRequest(db(), id, {
    state: "declined",
    declined_by: approver.name,
    declined_reason: reason.slice(0, 500) || "No reason given",
  });
  if (err) throw new PortOutError(err, 500);
}

/**
 * Close a finished cancellation.
 *
 * A cancellation with no numbers leaving has no carrier and no record: once
 * the signed form is back the work is a person suspending the service in the
 * portal, which no API of ours can do. This marks the request done rather
 * than leaving it open forever or declining it, which would read as refused.
 */
export async function close(id: string, approver: { name: string }): Promise<void> {
  const r = await load(id, ["form_sent", "awaiting_form_approval"]);
  const err = await patchRequest(db(), id, {
    state: "closed",
    form_signed_at: r.formSignedAt ?? new Date().toISOString(),
    csr_approved_by: approver.name,
    csr_approved_at: new Date().toISOString(),
  });
  if (err) throw new PortOutError(err, 500);
}

/** Set the PIN and the numbers by hand, when the carrier replied somewhere we are not watching. */
export async function setPin(
  id: string,
  pin: string,
  dids: string[],
): Promise<void> {
  const r = await load(id, ["awaiting_lnp", "pin_received", "awaiting_csr_approval"]);
  const clean = pin.trim();
  if (!clean) throw new PortOutError("A PIN is needed");

  const err = await patchRequest(db(), id, {
    pin: clean,
    dids: dids.map((d) => d.trim()).filter(Boolean),
    pin_received_at: r.pinReceivedAt ?? new Date().toISOString(),
    state: "awaiting_csr_approval",
  });
  if (err) throw new PortOutError(err, 500);
}

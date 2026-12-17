import { NextResponse } from "next/server";
import { createServiceRoleClient } from "@/lib/supabase/server";
import { requireEmployee, ApiAuthError } from "@/lib/api-auth";
import {
  getReviewItem, resolveReviewItem, addContactToCustomer, upsertVerdict,
  type ProposedContact,
} from "@/lib/db/email-intel";
import { domainOf } from "@/lib/email-intel/match";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Body {
  status: "approved" | "rejected";
  /** Required to approve a sender we could not place; ignored otherwise. */
  customerId?: string;
  customerName?: string;
  /** Lets the reviewer correct the name/title/phone before it is written. */
  proposed?: Partial<ProposedContact>;
}

/**
 * Approve or reject one queued suggestion.
 *
 * Approving is the only path by which a low-confidence guess reaches a
 * customer record, and it is a person's click - which is the entire bargain
 * the review queue exists to strike.
 *
 * Either way the sender gets a `human` verdict written. That is what stops
 * the nightly run re-proposing someone who has just been rejected: without
 * it, "no, that is our electrician" would be re-asked every month, and a
 * queue that re-asks is a queue people stop reading.
 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  let actor;
  try {
    actor = await requireEmployee();
  } catch (err) {
    if (err instanceof ApiAuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }

  const { id } = await params;
  let body: Body;
  try {
    body = (await req.json()) as Body;
  } catch {
    return NextResponse.json({ error: "Expected a JSON body" }, { status: 400 });
  }

  if (body.status !== "approved" && body.status !== "rejected") {
    return NextResponse.json({ error: "status must be approved or rejected" }, { status: 400 });
  }

  const sb = createServiceRoleClient();
  const item = await getReviewItem(sb, id);
  if (!item) return NextResponse.json({ error: "Not found" }, { status: 404 });

  // The write below uses the service role, so ownership is checked here
  // rather than left to a policy that this client bypasses.
  if (item.mailbox.toLowerCase() !== actor.email.toLowerCase()) {
    return NextResponse.json({ error: "Not your review item" }, { status: 403 });
  }
  if (item.status !== "pending") {
    return NextResponse.json({ error: `Already ${item.status}` }, { status: 409 });
  }

  const proposed: ProposedContact = {
    name: body.proposed?.name ?? item.proposed.name,
    email: body.proposed?.email ?? item.proposed.email,
    phone: body.proposed?.phone ?? item.proposed.phone,
    designation: body.proposed?.designation ?? item.proposed.designation,
  };

  let added = false;
  let addedTo: string | null = null;

  if (body.status === "approved") {
    const customerId = body.customerId ?? item.customerId;
    if (!customerId) {
      return NextResponse.json(
        { error: "Pick a customer before approving this one" },
        { status: 400 },
      );
    }
    const outcome = await addContactToCustomer(sb, customerId, proposed, actor.name || actor.email);
    added = outcome.added;
    addedTo = customerId;
    if (!added && outcome.reason === "no email") {
      return NextResponse.json({ error: "That suggestion has no email address" }, { status: 400 });
    }

    await upsertVerdict(sb, {
      address: item.senderAddress,
      displayName: proposed.name,
      domain: domainOf(item.senderAddress),
      kind: "contact",
      customerId,
      customerName: body.customerName ?? item.customerName,
      confidence: "high",
      decidedBy: "human",
      reason: `Confirmed by ${actor.name || actor.email}`,
      messageCount: 0,
    });
  } else {
    await upsertVerdict(sb, {
      address: item.senderAddress,
      displayName: item.proposed.name,
      domain: domainOf(item.senderAddress),
      kind: "vendor",
      customerId: null,
      customerName: null,
      confidence: "high",
      decidedBy: "human",
      reason: `Rejected by ${actor.name || actor.email} - not a customer contact`,
      messageCount: 0,
    });
  }

  await resolveReviewItem(sb, id, body.status, actor.name || actor.email);

  return NextResponse.json({
    ok: true,
    status: body.status,
    added,
    addedTo,
    // "Approved but not added" is a real outcome - somebody else may have
    // added the same person in between - and silence about it would look
    // like a bug.
    note: body.status === "approved" && !added ? "Contact already existed on that customer" : undefined,
  });
}

import { NextResponse } from "next/server";

import { ApiAuthError, requireAdmin } from "@/lib/api-auth";
import { createServiceRoleClient } from "@/lib/supabase/server";
import { approveCsr, approveForm, close, decline, PortOutError, requestPin, setPin } from "@/lib/port-out/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Each action is one render plus one Graph send.
export const maxDuration = 120;

interface Body {
  action: "approve-form" | "request-pin" | "approve-csr" | "close" | "decline" | "set-pin";
  /** approve-form: change who the form goes to before it goes. */
  recipientEmail?: string;
  recipientName?: string;
  /** decline: why, for the record. */
  reason?: string;
  /** set-pin: what the carrier sent back. */
  pin?: string;
  dids?: string[];
}

/**
 * Act on one request.
 *
 * Administrators only, and the actor's own name and mailbox are taken from
 * the session rather than the body: the PIN request goes out over a person's
 * name, so the person whose name it is has to be the one clicking.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  let actor;
  try {
    actor = await requireAdmin();
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }

  const { id } = await params;
  const body = (await req.json().catch(() => ({}))) as Body;

  // The display name, for the approved-by line. Falls back to the address,
  // which is still a person, rather than to "admin", which is nobody.
  const sb = createServiceRoleClient();
  const { data: me } = await sb
    .from("employees")
    .select("name")
    .ilike("email", actor.email)
    .maybeSingle();
  const approver = { name: String(me?.name ?? actor.email), email: actor.email };

  try {
    switch (body.action) {
      case "approve-form": {
        const r = await approveForm(id, approver, {
          recipientEmail: body.recipientEmail,
          recipientName: body.recipientName,
        });
        return NextResponse.json({ ok: true, sentTo: r.sentTo });
      }
      case "request-pin": {
        const r = await requestPin(id, approver);
        return NextResponse.json({ ok: true, sentFrom: r.sentFrom });
      }
      case "approve-csr": {
        const r = await approveCsr(id, approver);
        return NextResponse.json({ ok: true, sentTo: r.sentTo, numbers: r.numbers });
      }
      case "close": {
        await close(id, approver);
        return NextResponse.json({ ok: true });
      }
      case "decline": {
        await decline(id, approver, String(body.reason ?? ""));
        return NextResponse.json({ ok: true });
      }
      case "set-pin": {
        await setPin(id, String(body.pin ?? ""), Array.isArray(body.dids) ? body.dids.map(String) : []);
        return NextResponse.json({ ok: true });
      }
      default:
        return NextResponse.json({ error: "Unknown action" }, { status: 400 });
    }
  } catch (err) {
    if (err instanceof PortOutError) return NextResponse.json({ error: err.message }, { status: err.status });
    const message = err instanceof Error ? err.message : "unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

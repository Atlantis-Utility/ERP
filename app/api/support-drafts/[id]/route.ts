import { NextResponse } from "next/server";
import { createServiceRoleClient } from "@/lib/supabase/server";
import { requireEmployee, ApiAuthError } from "@/lib/api-auth";
import { reviseDraft, sendReviewedDraft, discardDraft } from "@/lib/email-intel/support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// A revision is one model call; send and discard are one Graph call each.
export const maxDuration = 120;

interface Body {
  action: "send" | "revise" | "discard";
  /** What to change. Required by revise, ignored otherwise. */
  instruction?: string;
}

/**
 * Act on one drafted reply: send it, ask for a rewrite, or throw it away.
 *
 * Ownership is checked here, before anything else, against the session's own
 * address - the id in the URL is a uuid a person could otherwise guess at.
 * Nobody, administrator included, can send from a mailbox that is not theirs:
 * a reply goes out over a person's name, so the person whose name it is has
 * to be the one clicking.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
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
  const body = (await req.json().catch(() => ({}))) as Body;

  const sb = createServiceRoleClient();
  const { data: row } = await sb
    .from("email_support_drafts")
    .select("id, mailbox, status")
    .eq("id", id)
    .maybeSingle();
  if (!row) return NextResponse.json({ error: "No such draft" }, { status: 404 });
  if (String(row.mailbox).toLowerCase() !== actor.email.toLowerCase()) {
    return NextResponse.json({ error: "That draft is in someone else's mailbox" }, { status: 403 });
  }

  try {
    if (body.action === "send") {
      const sent = await sendReviewedDraft(id);
      return NextResponse.json({ ok: true, sent: sent.subject });
    }
    if (body.action === "revise") {
      const instruction = String(body.instruction ?? "").trim();
      if (!instruction) {
        return NextResponse.json({ error: "Say what you want changed" }, { status: 400 });
      }
      const revision = await reviseDraft(id, instruction);
      return NextResponse.json({ ok: true, ...revision });
    }
    if (body.action === "discard") {
      await discardDraft(id);
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

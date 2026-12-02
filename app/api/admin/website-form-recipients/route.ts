import { NextResponse } from "next/server";
import { createServiceRoleClient } from "@/lib/supabase/server";
import { requireAdmin, ApiAuthError } from "@/lib/api-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The people who get an alert when someone submits a form on the website.
 * Admins manage the list in Settings > Website forms; the website reads the
 * active ones through /api/website-forms/recipients.
 *
 * Every method checks for an administrator and works with the service key:
 * the table has no browser policy, so nothing reaches it any other way.
 */

const TABLE = "website_form_recipients";
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function fail(err: unknown, what: string) {
  if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
  console.error("[admin:website-form-recipients]", err);
  return NextResponse.json({ error: `Couldn't ${what}` }, { status: 500 });
}

export async function GET() {
  try {
    await requireAdmin();
    const { data, error } = await createServiceRoleClient()
      .from(TABLE)
      .select("id, email, name, active, created_by, created_at")
      .order("created_at");
    if (error) throw error;
    return NextResponse.json({ recipients: data ?? [] });
  } catch (err) {
    return fail(err, "load the list");
  }
}

export async function POST(req: Request) {
  try {
    const actor = await requireAdmin();
    const body = (await req.json().catch(() => ({}))) as { email?: unknown; name?: unknown };
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const name = typeof body.name === "string" ? body.name.trim().slice(0, 120) : "";
    if (!EMAIL.test(email)) {
      return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
    }

    const { data, error } = await createServiceRoleClient()
      .from(TABLE)
      .insert({ email, name, created_by: actor.email })
      .select("id, email, name, active, created_by, created_at")
      .single();
    if (error?.code === "23505") {
      return NextResponse.json({ error: "That email is already on the list." }, { status: 409 });
    }
    if (error) throw error;
    return NextResponse.json({ recipient: data });
  } catch (err) {
    return fail(err, "add that person");
  }
}

export async function PATCH(req: Request) {
  try {
    await requireAdmin();
    const body = (await req.json().catch(() => ({}))) as { id?: unknown; active?: unknown };
    if (typeof body.id !== "string" || typeof body.active !== "boolean") {
      return NextResponse.json({ error: "Which person, and on or off?" }, { status: 400 });
    }
    const { error } = await createServiceRoleClient().from(TABLE).update({ active: body.active }).eq("id", body.id);
    if (error) throw error;
    return NextResponse.json({ ok: true });
  } catch (err) {
    return fail(err, "update that person");
  }
}

export async function DELETE(req: Request) {
  try {
    await requireAdmin();
    const id = new URL(req.url).searchParams.get("id");
    if (!id) return NextResponse.json({ error: "Which person?" }, { status: 400 });
    const { error } = await createServiceRoleClient().from(TABLE).delete().eq("id", id);
    if (error) throw error;
    return NextResponse.json({ ok: true });
  } catch (err) {
    return fail(err, "remove that person");
  }
}

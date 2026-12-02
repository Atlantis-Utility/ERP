import { NextResponse, type NextRequest } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { createServiceRoleClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The website (atlantisutility.com) asks this who to alert when someone
 * submits a form. It sends `Authorization: Bearer <WEBSITE_FORM_SECRET>`.
 *
 * Unlike the cron routes this fails closed: with no secret configured it
 * answers 503 rather than handing staff email addresses to anyone who asks.
 */

function authorized(req: NextRequest, secret: string) {
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export async function GET(req: NextRequest) {
  const secret = process.env.WEBSITE_FORM_SECRET;
  if (!secret) return NextResponse.json({ error: "not_configured" }, { status: 503 });
  if (!authorized(req, secret)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { data, error } = await createServiceRoleClient()
    .from("website_form_recipients")
    .select("email")
    .eq("active", true);
  if (error) {
    console.error("[website-forms:recipients]", error);
    return NextResponse.json({ error: "unavailable" }, { status: 500 });
  }
  return NextResponse.json(
    { emails: (data ?? []).map((r) => r.email as string) },
    { headers: { "Cache-Control": "no-store" } },
  );
}

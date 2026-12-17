import { NextResponse, type NextRequest } from "next/server";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { createServiceRoleClient } from "@/lib/supabase/server";
import type { Lead } from "@/lib/db/leads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The website (atlantisutility.com) sends every form submission here, so each
 * enquiry lands on the Leads page. It sends
 * `Authorization: Bearer <WEBSITE_FORM_SECRET>`, the same secret as the
 * form-alert recipients route, and fails closed without it.
 *
 * A submission from someone already in Leads (same email, or same phone
 * number) doesn't create a duplicate: it's added to that lead's activity, and
 * the lead moves to the top of the list.
 *
 * New website leads arrive unassigned and marked high priority, so they show
 * to administrators until someone assigns them.
 */

function authorized(req: NextRequest, secret: string) {
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const MAX = { short: 200, long: 5000 };

const text = (v: unknown, max = MAX.short) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** First-touch attribution the website collects: where the visitor came from. */
type Attribution = Partial<
  Record<"landingPage" | "referrer" | "utmSource" | "utmMedium" | "utmCampaign" | "utmTerm" | "utmContent" | "gclid", string>
>;

interface Submission {
  form: string;
  name: string;
  business: string;
  phone: string;
  email: string;
  city: string;
  topic: string;
  message: string;
  page: string;
  attribution: Attribution;
}

function readSubmission(body: unknown): Submission | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const raw = (b.attribution && typeof b.attribution === "object" ? b.attribution : {}) as Record<string, unknown>;
  const attribution: Attribution = {};
  for (const key of ["landingPage", "referrer", "utmSource", "utmMedium", "utmCampaign", "utmTerm", "utmContent", "gclid"] as const) {
    const v = text(raw[key], 500);
    if (v) attribution[key] = v;
  }
  const s: Submission = {
    form: text(b.form) || "Website form",
    name: text(b.name),
    business: text(b.business),
    phone: text(b.phone),
    email: text(b.email).toLowerCase(),
    city: text(b.city),
    topic: text(b.topic),
    message: text(b.message, MAX.long),
    page: text(b.page, 500),
    attribution,
  };
  // The website validates these; anything missing both ways to reach the
  // person isn't a lead anyone can follow up.
  if (!s.name || (!s.email && !s.phone)) return null;
  return s;
}

/** "Ventura, CA" → city and state; anything else is kept as written. */
function splitCity(value: string): { city?: string; state?: string; location?: string } {
  const m = value.match(/^(.+?),\s*([A-Za-z]{2})$/);
  if (m) return { city: m[1].trim(), state: m[2].toUpperCase() };
  return value ? { location: value } : {};
}

/** One readable line about where the visitor came from, or "" if nothing is known. */
function sourceLine(s: Submission): string {
  const a = s.attribution;
  const parts = [
    a.utmSource && `source ${a.utmSource}`,
    a.utmMedium && `medium ${a.utmMedium}`,
    a.utmCampaign && `campaign ${a.utmCampaign}`,
    a.utmTerm && `term ${a.utmTerm}`,
    a.gclid && "Google Ads click",
    !a.utmSource && a.referrer && `referred by ${a.referrer}`,
    a.landingPage && `landed on ${a.landingPage}`,
  ].filter(Boolean);
  return parts.join(", ");
}

function description(s: Submission): string {
  const lines = [
    `${s.form}${s.topic ? `: ${s.topic}` : ""}`,
    s.message || "(No message)",
    "",
    s.page ? `Submitted on ${s.page}` : "",
    sourceLine(s) ? `Came from: ${sourceLine(s)}` : "",
  ];
  return lines.filter((l, i) => l || i === 2).join("\n").trim();
}

function activitySummary(s: Submission): string {
  const what = `Submitted the ${s.form.toLowerCase()}${s.topic ? ` about ${s.topic}` : ""}`;
  const msg = s.message ? `: “${s.message.length > 400 ? `${s.message.slice(0, 400)}…` : s.message}”` : "";
  return `${what}${msg}`;
}

type ExistingLead = { id: string; data: Lead };

const digits = (v: string) => v.replace(/\D/g, "");

export async function POST(req: NextRequest) {
  const secret = process.env.WEBSITE_FORM_SECRET;
  if (!secret) return NextResponse.json({ error: "not_configured" }, { status: 503 });
  if (!authorized(req, secret)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const s = readSubmission(body);
  if (!s) return NextResponse.json({ error: "invalid_submission" }, { status: 400 });

  const db = createServiceRoleClient();
  const now = new Date().toISOString();
  const detail = { form: s.form, submission: { ...s }, receivedAt: now };

  try {
    // Someone already in Leads? Match on email first, then on the phone's
    // digits (the last ten, so "+1" and punctuation don't matter).
    let existing: ExistingLead | null = null;
    if (s.email) {
      // ilike for case; the email is escaped so "_" and "%" match literally.
      const pattern = s.email.replace(/[\\%_]/g, (c) => `\\${c}`);
      const { data, error } = await db.from("leads").select("id, data").ilike("data->>email", pattern).limit(1);
      if (error) throw error;
      existing = (data?.[0] as ExistingLead | undefined) ?? null;
    }
    const phone10 = digits(s.phone).slice(-10);
    if (!existing && phone10.length === 10) {
      const { data, error } = await db.from("leads").select("id, data").like("phone_digits", `%${phone10}`).limit(1);
      if (error) throw error;
      existing = (data?.[0] as ExistingLead | undefined) ?? null;
    }

    if (existing) {
      // Fill in only what the lead is missing; never overwrite what staff entered.
      const patch: Partial<Lead> = { updatedAt: now };
      const place = splitCity(s.city);
      if (!existing.data.email && s.email) patch.email = s.email;
      if (!existing.data.phone && s.phone) patch.phone = s.phone;
      if (!existing.data.pocName && s.name) patch.pocName = s.name;
      if (!existing.data.city && !existing.data.location) Object.assign(patch, place);
      const { error: upErr } = await db
        .from("leads")
        .update({ data: { ...existing.data, ...patch }, updated_at: now })
        .eq("id", existing.id);
      if (upErr) throw upErr;
      await logFormActivity(db, {
        lead_id: existing.id,
        actor_name: "Website",
        kind: "form",
        summary: activitySummary(s),
        detail,
      });
      return NextResponse.json({ leadId: existing.id, created: false, url: leadUrl(existing.id) });
    }

    const id = `lead-${randomUUID()}`;
    const lead: Lead = {
      id,
      companyName: s.business || s.name,
      pocName: s.name,
      phone: s.phone || undefined,
      email: s.email || undefined,
      ...splitCity(s.city),
      source: "website",
      status: "new",
      priority: "high",
      description: description(s),
      tags: ["website", ...(s.topic ? [s.topic] : [])],
      createdByName: "Website",
      createdAt: now,
      updatedAt: now,
    };
    const { error: insErr } = await db.from("leads").insert({ id, status: lead.status, updated_at: now, data: lead });
    if (insErr) throw insErr;
    await logFormActivity(db, {
      lead_id: id,
      actor_name: "Website",
      kind: "form",
      summary: activitySummary(s),
      detail,
    });
    return NextResponse.json({ leadId: id, created: true, url: leadUrl(id) }, { status: 201 });
  } catch (err) {
    console.error("[website-forms:leads]", err);
    return NextResponse.json({ error: "unavailable" }, { status: 500 });
  }
}

/** The submission on the lead's activity trail. Never fails the request: the lead is already saved. */
async function logFormActivity(db: ReturnType<typeof createServiceRoleClient>, row: Record<string, unknown>) {
  const { error } = await db.from("lead_activity").insert(row);
  if (error) console.error("[website-forms:leads] activity not recorded", error);
}

function leadUrl(id: string): string | null {
  const base = (process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/$/, "");
  return base ? `${base}/leads?lead=${encodeURIComponent(id)}` : null;
}

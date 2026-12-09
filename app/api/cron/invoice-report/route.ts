import { NextRequest, NextResponse } from "next/server";
import { fetchFreshPortalCustomers, isPortalConfigured } from "@/lib/ringlogix-portal";
import { createServiceRoleClient } from "@/lib/supabase/server";
import { generateReport, reportEmailHtml, type AccountSnapshot } from "@/lib/invoice-report";
import { sendEmail, isEmailConfigured } from "@/lib/email/resend";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * The month-end receivables email.
 *
 * Runs daily and does nothing on 29 days out of 30. That is not waste, it
 * is the only way to get a monthly job on this Vercel plan: Hobby crons
 * fire once a day and the schedule cannot name "last day of the month",
 * which is a moving target anyway (28th, 29th, 30th, 31st). So the
 * schedule is daily and the date check is here.
 *
 * `?force=1` sends it whatever the date, for testing. `?dry=1` builds the
 * whole report and returns it without sending, which is what you want the
 * first time.
 */
function isAuthorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return true; // not configured — dev and local
  return req.headers.get("authorization") === `Bearer ${secret}`;
}

/** True on the last calendar day of the month, in the server's timezone. */
function isLastDayOfMonth(d: Date): boolean {
  const next = new Date(d.getTime() + 86_400_000);
  return next.getMonth() !== d.getMonth();
}

const money = (v: unknown) => Number(String(v ?? "").replace(/[^0-9.-]/g, "")) || 0;

/**
 * Administrators with a working address.
 *
 * Read from `employees.accessRole`, not from any is_admin() helper - that
 * one is true for everybody, and a receivables report is not something to
 * send to everybody.
 */
async function adminRecipients(
  supabase: ReturnType<typeof createServiceRoleClient>,
): Promise<string[]> {
  const { data, error } = await supabase.from("employees").select("email, status, data");
  if (error) throw error;

  return (data ?? [])
    .filter((e: Record<string, unknown>) => {
      const emp = (e.data ?? {}) as { accessRole?: string };
      const active = !/inactive|disabled|removed/i.test(String(e.status ?? ""));
      return emp.accessRole === "Administrator" && active && Boolean(e.email);
    })
    .map((e: Record<string, unknown>) => String(e.email));
}

export async function GET(req: NextRequest) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!isPortalConfigured()) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }

  const force = req.nextUrl.searchParams.get("force") === "1";
  const dry = req.nextUrl.searchParams.get("dry") === "1";
  const now = new Date();

  if (!force && !isLastDayOfMonth(now)) {
    return NextResponse.json({ ok: true, skipped: "not month end", date: now.toISOString() });
  }

  try {
    // Live, not the mirror: this is the number somebody will act on, and
    // the mirror has been days stale before now.
    const customers = await fetchFreshPortalCustomers();
    const accounts: AccountSnapshot[] = customers.map((c) => ({
      id: c.id,
      company: c.company,
      status: c.status,
      balance: money(c.balance),
      creditLimit: money(c.creditLimit),
    }));

    const report = await generateReport(accounts, now);

    const supabase = createServiceRoleClient();
    const to = await adminRecipients(supabase);

    if (dry) {
      return NextResponse.json({
        ok: true,
        dryRun: true,
        wouldSendTo: to,
        invoiceCount: report.invoiceCount,
        outstanding: report.outstanding,
        owing: report.owing.length,
        flagged: report.flagged.map((f) => ({
          customer: f.customer,
          owed: f.owed,
          daysOverdue: f.daysOverdue,
          reasons: f.reasons,
        })),
        buckets: report.buckets,
      });
    }

    if (to.length === 0) {
      return NextResponse.json({ ok: false, error: "no administrator has an email address on file" }, { status: 500 });
    }
    if (!isEmailConfigured()) {
      return NextResponse.json({ ok: false, error: "EMAIL_NOT_CONFIGURED" }, { status: 503 });
    }

    const month = now.toLocaleDateString("en-US", { month: "long", year: "numeric" });
    await sendEmail({
      to,
      subject: `Receivables — ${month} — ${report.owing.length} customers owe money`,
      html: reportEmailHtml(report, process.env.NEXT_PUBLIC_APP_URL),
    });

    return NextResponse.json({
      ok: true,
      sentTo: to,
      invoiceCount: report.invoiceCount,
      outstanding: report.outstanding,
      owing: report.owing.length,
      flagged: report.flagged.length,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

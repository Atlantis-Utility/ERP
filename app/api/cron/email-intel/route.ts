import { NextRequest, NextResponse } from "next/server";
import { createServiceRoleClient } from "@/lib/supabase/server";
import { requireAdmin, ApiAuthError } from "@/lib/api-auth";
import { runMailboxAnalysis } from "@/lib/email-intel/run";
import { runSupport } from "@/lib/email-intel/support";
import { runDetect } from "@/lib/port-out/detect";
import { runLnpSweep } from "@/lib/port-out/lnp";
import { extraMailboxes } from "@/lib/port-out/mailboxes";
import { isGraphConfigured, isMissingMailbox } from "@/lib/microsoft/graph";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Per mailbox: two Haiku calls for the analysis, a voice build at most
// weekly, and up to MAX_DRAFTS Sonnet calls for the support pass, plus the
// body fetches each needs. The caps in run.ts and support.ts are what keep a
// backlog from stretching this; START_NO_LATER_THAN_MS below keeps the last
// mailbox from being started with no time to finish.
export const maxDuration = 300;

/**
 * The daily mailbox pass.
 *
 * Two ways in, deliberately:
 *
 *   Vercel's scheduler, authenticated with CRON_SECRET as a bearer token.
 *   A signed-in administrator, for running it by hand - which is also the
 *   only way to use ?dry=1, so the run can be inspected before it is
 *   allowed to write anything.
 *
 * Which mailboxes it covers is decided one person at a time, on the
 * Employees page, and never by a default. Resolution order:
 *
 *   ?mailbox=a@x,b@x        one-off, admin only
 *   EMAIL_INTEL_MAILBOXES   an explicit comma-separated list; an escape
 *                           hatch for testing, not the normal path
 *   the switches            every employee whose record says emailIntel
 *
 * So an empty switch list means this job reads nothing, which is the right
 * behaviour for a job that reads mail: it does nothing until a person has
 * been named by a human. Graph cannot enumerate mailboxes for us anyway
 * (no User.Read.All), so the list has to come from a table we own.
 *
 * Each mailbox is wholly independent: its own scan cursor, its own review
 * queue scoped to its owner by RLS, and digest cards assigned to that
 * person. Turning this on for two people does not pool their mail.
 *
 * The same switch now covers two passes. The analysis pass reads the mail
 * and writes contacts, review items and the digest; the support pass drafts
 * replies to customer questions nobody has answered. The support pass only
 * ever writes to that person's own Drafts folder - it never sends, and
 * `?dry=1` skips it entirely.
 */
const COMPANY_DOMAIN = "atlantisutility.com";

/**
 * Stop starting new mailboxes near the function's wall-clock limit.
 *
 * A mailbox left unstarted is not a mailbox skipped: it has no cursor move,
 * so the next run begins exactly where this one would have. Better to finish
 * four mailboxes properly than to be killed mid-fifth.
 */
const START_NO_LATER_THAN_MS = 240_000;

function hasCronSecret(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  return req.headers.get("authorization") === `Bearer ${secret}`;
}

const normalise = (s: string) => s.trim().toLowerCase();

/**
 * The mailboxes somebody has switched on, from the Employees page.
 *
 * Opt-in, one person at a time. There is deliberately no "everyone" here:
 * the previous version of this function returned every active employee, and
 * a list that grows by itself is the wrong shape for a job that reads mail -
 * hiring someone should not start reading their inbox that night.
 *
 * Absent counts as off. A record with no `emailIntel` field, a null, or a
 * string that happens to be truthy are all treated as "no", because the only
 * safe reading of a missing answer here is the one that reads nothing.
 */
async function enabledEmployeeMailboxes(
  sb: ReturnType<typeof createServiceRoleClient>,
): Promise<string[]> {
  const { data, error } = await sb.from("employees").select("email, status, data");
  if (error) throw error;
  return (data ?? [])
    .filter((r) => {
      const enabled = (r.data as { emailIntel?: unknown } | null)?.emailIntel;
      if (enabled !== true) return false;

      const email = normalise(String(r.email ?? ""));
      if (!email.endsWith(`@${COMPANY_DOMAIN}`)) return false;

      // A departed employee's mailbox is not ours to keep mining, whatever
      // the switch still says - nobody remembers to untick it on the way out.
      const status = normalise(String(r.status ?? ""));
      return status !== "inactive" && status !== "terminated" && status !== "offboarded";
    })
    .map((r) => normalise(String(r.email)))
    .sort();
}

async function resolveMailboxes(
  sb: ReturnType<typeof createServiceRoleClient>,
  param: string | null,
): Promise<string[]> {
  const fromList = (raw: string) => raw.split(",").map(normalise).filter(Boolean);

  if (param) return fromList(param);

  const configured = process.env.EMAIL_INTEL_MAILBOXES?.trim();
  // "all" used to mean every active employee. It no longer means anything,
  // and is read as "use the switches" rather than ignored, so an environment
  // still carrying the old value quietly narrows to the opted-in list
  // instead of expanding to the whole company.
  if (configured && normalise(configured) !== "all") return fromList(configured);

  return enabledEmployeeMailboxes(sb);
}

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const dryRun = url.searchParams.get("dry") === "1";
  const mailboxParam = url.searchParams.get("mailbox");
  const sinceParam = url.searchParams.get("since") ?? undefined;

  // The scheduler gets in on the secret alone. A human has to be an admin,
  // because this reads a mailbox and writes to shared customer records.
  //
  // Note this is stricter than /api/cron/ticket-acknowledgements, which
  // treats an unset CRON_SECRET as "allow". That is defensible for sending
  // an acknowledgement to a ticket; it is not defensible for a route that
  // reads somebody's mailbox.
  if (!hasCronSecret(req)) {
    try {
      await requireAdmin();
    } catch (err) {
      if (err instanceof ApiAuthError) {
        // Without CRON_SECRET, Vercel's scheduler sends no authorization
        // header at all and lands here every night. A bare 401 would make
        // that look like a session problem for weeks, so say the actual
        // reason out loud in the log.
        if (!process.env.CRON_SECRET) {
          return NextResponse.json(
            { error: "CRON_SECRET is not set - the scheduler cannot authenticate to this route" },
            { status: 503 },
          );
        }
        return NextResponse.json({ error: err.message }, { status: err.status });
      }
      throw err;
    }
  }

  if (!isGraphConfigured()) {
    return NextResponse.json({ error: "graph_not_configured" }, { status: 503 });
  }

  const sb = createServiceRoleClient();

  let mailboxes: string[];
  try {
    mailboxes = await resolveMailboxes(sb, mailboxParam);
  } catch (err) {
    const message = err instanceof Error ? err.message : "unknown error";
    return NextResponse.json({ error: `Could not resolve mailboxes: ${message}` }, { status: 500 });
  }
  if (mailboxes.length === 0) {
    return NextResponse.json({ error: "No mailboxes to process" }, { status: 400 });
  }

  const startedAt = Date.now();
  const results: Record<string, unknown>[] = [];
  const failures: { mailbox: string; error: string }[] = [];
  const notStarted: string[] = [];
  const noMailbox: string[] = [];

  for (const mailbox of mailboxes) {
    if (results.length > 0 && Date.now() - startedAt > START_NO_LATER_THAN_MS) {
      notStarted.push(mailbox);
      continue;
    }
    try {
      const result = await runMailboxAnalysis(sb, { mailbox, since: sinceParam, dryRun });

      // The support pass runs after the analysis, on the same switch, and is
      // skipped on a dry run: a draft in somebody's Drafts folder is a write,
      // however harmless it looks, and ?dry=1 means this route writes nothing.
      //
      // It is also deliberately not inside the try/catch above. A failure
      // here must not discard the analysis that already succeeded - the
      // cursor has moved, so that mail would not be looked at again.
      let support: unknown = dryRun ? "skipped on dry run" : undefined;
      if (!dryRun) {
        try {
          support = await runSupport(mailbox);
        } catch (err) {
          const message = err instanceof Error ? err.message : "unknown error";
          console.error(`[support] ${mailbox}:`, message);
          support = { error: message };
        }
      }

      // Port-outs and cancellations, and the carrier's answer to the ones
      // already asked. Both run on a dry run too: the detector raises
      // nothing in that mode, it only reports what it would have raised,
      // and the sweep writes only to requests a person already approved.
      let portOut: unknown;
      try {
        const [found, carrier] = await Promise.all([
          runDetect(mailbox, { dryRun }),
          dryRun ? Promise.resolve(null) : runLnpSweep(mailbox),
        ]);
        portOut = carrier ? { found, carrier } : { found };
      } catch (err) {
        const message = err instanceof Error ? err.message : "unknown error";
        console.error(`[port-out] ${mailbox}:`, message);
        portOut = { error: message };
      }

      results.push({ ...(result as unknown as Record<string, unknown>), support, portOut });
    } catch (err) {
      // An account with no mailbox is listed, not broken - several staff
      // accounts have no Exchange licence. Reporting those as failures every
      // night would bury the failures that matter.
      if (isMissingMailbox(err)) {
        noMailbox.push(mailbox);
        continue;
      }
      // One unreachable mailbox must not cost the others their run. Its
      // cursor is untouched, so the next pass picks it up where it left off.
      const message = err instanceof Error ? err.message : "unknown error";
      console.error(`[email-intel] ${mailbox}:`, message);
      failures.push({ mailbox, error: message });
    }
  }

  // ── The shared mailboxes ──────────────────────────────────────────────
  // service@ is where customers actually write when they want to cancel, and
  // it has no employee record, so the switch list can never reach it. It gets
  // the port-out pass only: no analysis, no voice profile, no reply drafting.
  // A mailbox named explicitly in ?mailbox= is a targeted run and is left
  // exactly as asked.
  const shared: Record<string, unknown>[] = [];
  if (!mailboxParam) {
    for (const box of extraMailboxes(mailboxes)) {
      try {
        const found = await runDetect(box, { dryRun });
        const carrier = dryRun ? null : await runLnpSweep(box);
        shared.push({ mailbox: box, found, ...(carrier ? { carrier } : {}) });
      } catch (err) {
        const message = err instanceof Error ? err.message : "unknown error";
        if (isMissingMailbox(err)) continue;
        console.error(`[port-out] ${box}:`, message);
        shared.push({ mailbox: box, error: message });
      }
    }
  }

  return NextResponse.json({
    ...(shared.length ? { shared } : {}),
    ok: failures.length === 0,
    dryRun,
    mailboxes: mailboxes.length,
    ...(noMailbox.length ? { noMailbox } : {}),
    // A single-mailbox run keeps the flat shape it has always had, so
    // anything already reading this response is not broken by the list.
    ...(results.length === 1 && failures.length === 0 && notStarted.length === 0 && noMailbox.length === 0
      ? results[0]
      : { results, failures, notStarted }),
  });
}

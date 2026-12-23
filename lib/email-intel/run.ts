import type { SupabaseClient } from "@supabase/supabase-js";
import type { KanbanCard } from "@/components/tasks/AddTaskDrawer";
import { listMessages, getMessageText, isGraphConfigured, type GraphMessage } from "../microsoft/graph";
import { listCachedCustomers } from "../db/ringlogix-customers";
import {
  getScanState, setScanState, getAllVerdicts, upsertVerdict, touchVerdicts,
  queueReviewItem, addContactToCustomer, upsertTaskCard, taskExists,
  type StoredVerdict,
} from "../db/email-intel";
import {
  buildCustomerIndex, classifyByRules, domainOf, OUR_DOMAIN,
  type CustomerIndex, type ProfileContact,
} from "./match";
import {
  classifySenders, summarizeDay, isAnalysisConfigured, takeUsage,
  type SenderCandidate, type SenderVerdict, type ModelUsage,
} from "./analyze";

/**
 * The nightly pass over one mailbox.
 *
 * Order matters and is the whole design:
 *
 *   1. rules settle everything they can, for free
 *   2. the model is asked only about the residue, once per sender ever
 *   3. a high-confidence contact at a known customer is written in
 *   4. everything else becomes a review card
 *   5. the day's mail becomes a digest and action items
 *
 * Step 3 is the only place this writes into shared customer data, and it is
 * deliberately the narrowest branch in the file. Measured against a real
 * month, it fires for about one sender in ten; the rest of the funnel exists
 * so the other nine do not quietly become bad records.
 */

/** First run has no cursor. A fortnight is enough to be useful, small enough to be cheap. */
const FIRST_RUN_DAYS = 14;

/**
 * How many unsettled senders the model is asked about in one run.
 *
 * A bound on the bill, not a target. Steady state is a handful a day; this
 * only bites on a first run or after a long outage, and the overflow is not
 * lost - it has no verdict, so the next run picks it up.
 */
const MAX_CANDIDATES_PER_RUN = 30;

/** Bodies are fetched one request each, so the slowest part of the run. */
const MAX_BODY_FETCHES = 30;

export interface RunResult {
  mailbox: string;
  windowFrom: string;
  received: number;
  sent: number;
  newSenders: number;
  classified: number;
  autoAdded: { address: string; customer: string }[];
  queuedForReview: number;
  skipped: number;
  actionItems: number;
  digestTaskId: string | null;
  /** What the model calls in this run actually cost. Null if none were made. */
  usage: ModelUsage | null;
  notes: string[];
}

function hashId(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/**
 * The business day a digest belongs to, in Pacific time.
 *
 * Not UTC. The cron fires at 13:00 UTC, which is still the previous evening
 * in California - so a UTC key titled the first run for the 17th over a
 * summary that was plainly about the 16th. The id is
 * derived from this too, so getting it wrong would also mean two digests for
 * one working day whenever a run straddled midnight UTC.
 *
 * en-CA because it formats as YYYY-MM-DD, which sorts.
 */
const PT_DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Los_Angeles",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const dayKey = (d: Date) => PT_DAY.format(d);

/**
 * The colleagues on a thread, as addresses a login can be matched against.
 *
 * Only company addresses survive. An external one can never match a login,
 * so keeping it would widen nothing and would write a customer's address
 * into a field that exists purely to answer "may this person see the card".
 *
 * The mailbox owner is dropped too: they reach the card through `assignees`
 * already, and listing them here would say nothing new.
 */
function colleaguesOnThread(m: GraphMessage | undefined, mailbox: string): string[] {
  if (!m) return [];
  const mine = mailbox.trim().toLowerCase();
  const seen = new Set<string>();
  for (const a of [m.from, ...m.toRecipients, ...m.ccRecipients]) {
    const addr = a?.address?.trim().toLowerCase();
    if (!addr || addr === mine) continue;
    if (!addr.endsWith(`@${OUR_DOMAIN}`)) continue;
    seen.add(addr);
  }
  return [...seen];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** 1 -> "1st", 11 -> "11th", 22 -> "22nd". The teens are the exception. */
function ordinal(n: number): string {
  const v = n % 100;
  if (v >= 11 && v <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
}

/** "2026-12-12" -> "12th Dec 2026", for anything a person reads. */
function prettyDay(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  return `${ordinal(d)} ${MONTHS[m - 1]} ${y}`;
}

/** An ISO instant as "2nd Dec 2026 at 23:17", in Pacific time. */
function prettyMoment(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Los_Angeles",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
  return `${prettyDay(dayKey(d))} at ${time}`;
}

interface SenderSighting {
  address: string;
  displayName: string;
  count: number;
  latest: GraphMessage;
}

function aggregateSenders(messages: GraphMessage[]): Map<string, SenderSighting> {
  const out = new Map<string, SenderSighting>();
  for (const m of messages) {
    if (!m.from?.address) continue;
    const addr = m.from.address;
    const existing = out.get(addr);
    if (existing) {
      existing.count++;
      if (m.receivedDateTime > existing.latest.receivedDateTime) existing.latest = m;
      if (!existing.displayName && m.from.name) existing.displayName = m.from.name;
    } else {
      out.set(addr, { address: addr, displayName: m.from.name, count: 1, latest: m });
    }
  }
  return out;
}

async function loadCustomerIndex(sb: SupabaseClient): Promise<CustomerIndex> {
  const [customers, profiles, employees] = await Promise.all([
    listCachedCustomers(sb),
    sb.from("customer_profiles").select("customer_id, contacts"),
    sb.from("employees").select("name"),
  ]);
  if (profiles.error) throw profiles.error;
  if (employees.error) throw employees.error;

  return buildCustomerIndex(
    customers,
    (profiles.data ?? []).map((r) => ({
      customer_id: r.customer_id as string,
      contacts: (r.contacts as ProfileContact[] | null) ?? [],
    })),
    (employees.data ?? []).map((r) => ({ name: r.name as string | null })),
  );
}

/**
 * Who owns this mailbox, so cards land on their board.
 *
 * `employees` carries name and email as real columns beside the `data`
 * blob, and `ilike` is how lib/api-auth.ts matches the same thing - worth
 * matching, because an address that resolves one way for auth and another
 * way here would assign cards to nobody for reasons no one would guess.
 */
async function resolveEmployee(
  sb: SupabaseClient,
  mailbox: string,
): Promise<{ name: string; employeeId: string } | null> {
  const { data, error } = await sb
    .from("employees")
    .select("id, name")
    .ilike("email", mailbox)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return { name: String(data.name ?? "").trim(), employeeId: data.id as string };
}

export async function runMailboxAnalysis(
  sb: SupabaseClient,
  opts: { mailbox: string; since?: string; dryRun?: boolean },
): Promise<RunResult> {
  const { mailbox, dryRun = false } = opts;
  const notes: string[] = [];

  if (!isGraphConfigured()) throw new Error("graph_not_configured");

  const state = await getScanState(sb, mailbox);
  const windowFrom =
    opts.since ??
    state?.lastScannedAt ??
    new Date(Date.now() - FIRST_RUN_DAYS * 86_400_000).toISOString();
  // Graph wants seconds precision and rejects the millisecond form.
  const graphSince = new Date(windowFrom).toISOString().replace(/\.\d{3}Z$/, "Z");
  const runStartedAt = new Date().toISOString();

  const [received, sent] = await Promise.all([
    listMessages({ mailbox, folder: "inbox", since: graphSince }),
    listMessages({ mailbox, folder: "sentitems", since: graphSince }).catch((e) => {
      // Sent mail only improves the digest's "did we reply" judgement. Losing
      // it should degrade the summary, not fail the run.
      notes.push(`Sent items unavailable: ${e instanceof Error ? e.message : "error"}`);
      return [] as GraphMessage[];
    }),
  ]);

  const result: RunResult = {
    mailbox,
    windowFrom,
    received: received.length,
    sent: sent.length,
    newSenders: 0,
    classified: 0,
    autoAdded: [],
    queuedForReview: 0,
    skipped: 0,
    actionItems: 0,
    digestTaskId: null,
    usage: null,
    notes,
  };

  if (received.length === 0) {
    if (!dryRun) await setScanState(sb, mailbox, { lastScannedAt: runStartedAt, lastResult: { ...result } });
    notes.push("Nothing new in the window.");
    return result;
  }

  const [index, verdicts, employee] = await Promise.all([
    loadCustomerIndex(sb),
    getAllVerdicts(sb),
    resolveEmployee(sb, mailbox),
  ]);
  if (!employee) notes.push(`No employee record matches ${mailbox}; cards will be unassigned.`);

  const senders = aggregateSenders(received);

  // ── Phase 1: rules ─────────────────────────────────────────────────────
  const candidates: SenderSighting[] = [];
  const sightingCounts = new Map<string, number>();
  const ruleContext = new Map<string, { customerId: string | null; customerName: string | null; reason: string }>();

  for (const s of senders.values()) {
    sightingCounts.set(s.address, s.count);
    if (verdicts.has(s.address)) {
      result.skipped++;
      continue;
    }
    result.newSenders++;

    const verdict = classifyByRules(s.address, index, s.displayName);
    if (verdict.kind === "candidate") {
      candidates.push(s);
      ruleContext.set(s.address, {
        customerId: verdict.customerId,
        customerName: verdict.customerName,
        reason: verdict.reason,
      });
      continue;
    }

    // internal / known / vendor are final; record so we never look again.
    const kind: StoredVerdict["kind"] =
      verdict.kind === "internal" ? "internal" : verdict.kind === "vendor" ? "vendor" : "contact";
    if (!dryRun) {
      await upsertVerdict(sb, {
        address: s.address,
        displayName: s.displayName,
        domain: domainOf(s.address),
        kind,
        customerId: null,
        customerName: null,
        confidence: "high",
        decidedBy: "rules",
        reason: verdict.reason,
        messageCount: s.count,
      });
    }
    result.skipped++;
  }

  if (!dryRun) await touchVerdicts(sb, sightingCounts, verdicts);

  // ── Phase 2: the model, on the residue only ────────────────────────────
  const batch = candidates.slice(0, MAX_CANDIDATES_PER_RUN);

  /*
   * Senders this run did not settle.
   *
   * They matter to the cursor, not just to the log. A sender with no verdict
   * is only "picked up next run" if the next run still looks at the window
   * they arrived in - so the cursor must not advance past the oldest of
   * them. Without this, a run that hit the candidate cap, or ran before the
   * API key was set, would move the window forward and those people would
   * never be examined again unless they happened to write in afresh.
   */
  const deferred: SenderSighting[] = candidates.slice(MAX_CANDIDATES_PER_RUN);
  if (deferred.length > 0) {
    notes.push(`${deferred.length} more new senders deferred to the next run.`);
  }

  if (batch.length > 0 && !isAnalysisConfigured()) {
    notes.push("ANTHROPIC_API_KEY is not set - new senders were left undecided for the next run.");
    deferred.push(...batch);
  } else if (batch.length > 0) {
    const bodies = new Map<string, string>();
    for (const s of batch.slice(0, MAX_BODY_FETCHES)) {
      bodies.set(s.address, await getMessageText(mailbox, s.latest.id).catch(() => ""));
    }

    const payload: SenderCandidate[] = batch.map((s) => ({
      address: s.address,
      displayName: s.displayName,
      ruleReason: ruleContext.get(s.address)?.reason ?? "",
      matchedCustomer: ruleContext.get(s.address)?.customerName ?? null,
      sampleSubject: s.latest.subject,
      sampleBody: bodies.get(s.address) || s.latest.bodyPreview,
    }));

    /*
     * A model failure is a bad night, not a lost one.
     *
     * Without this, one rejected request - an expired key, a rate limit, an
     * org-level key that names no workspace - throws out of the whole run:
     * no digest, no scan state written, and the operator sees a bare 500.
     * Degrading instead keeps the rule-based verdicts already cached, holds
     * the cursor over everything undecided, and says why in the notes.
     */
    let decided = new Map<string, SenderVerdict>();
    try {
      decided = await classifySenders(payload);
    } catch (err) {
      notes.push(`Sender classification failed: ${err instanceof Error ? err.message : "error"}`);
    }
    result.classified = decided.size;
    if (decided.size < batch.length) {
      notes.push(`${batch.length - decided.size} sender(s) came back undecided and will be retried.`);
    }

    for (const s of batch) {
      const v = decided.get(s.address);
      if (!v) {
        deferred.push(s); // no verdict stored -> hold the cursor and retry
        continue;
      }

      const ctx = ruleContext.get(s.address);
      const matchedCustomerId = ctx?.customerId ?? null;
      const matchedCustomerName = ctx?.customerName ?? null;

      const proposed = {
        name: v.person_name || s.displayName || "",
        email: s.address,
        phone: v.phone || "",
        designation: v.job_title || "",
      };

      // The one auto-write branch: the model says a real contact, says so
      // confidently, and the domain already belongs to a customer on file.
      const autoAddable =
        v.kind === "contact" && v.confidence === "high" && Boolean(matchedCustomerId);

      if (autoAddable && !dryRun) {
        const added = await addContactToCustomer(sb, matchedCustomerId!, proposed, "email-intel");
        if (added.added) {
          result.autoAdded.push({ address: s.address, customer: matchedCustomerName ?? matchedCustomerId! });
        }
      } else if (autoAddable && dryRun) {
        result.autoAdded.push({ address: s.address, customer: matchedCustomerName ?? matchedCustomerId! });
      }

      if (!dryRun) {
        await upsertVerdict(sb, {
          address: s.address,
          displayName: v.person_name || s.displayName,
          domain: domainOf(s.address),
          kind: v.kind === "contact" ? "contact" : v.kind === "vendor" ? "vendor" : v.kind === "automated" ? "automated" : "unknown",
          customerId: matchedCustomerId,
          customerName: matchedCustomerName,
          confidence: v.confidence,
          decidedBy: "claude",
          reason: v.reason,
          messageCount: s.count,
        });
      }

      // Anything a human should look at. A vendor or a robot is not one of
      // them - that is the decision, and re-asking the user to confirm every
      // notification address is how a review queue gets ignored.
      const needsReview =
        !autoAddable && (v.kind === "contact" || (v.kind === "unknown" && Boolean(matchedCustomerId)));

      if (needsReview && !dryRun) {
        const queued = await queueReviewItem(sb, {
          mailbox,
          kind: matchedCustomerId ? "contact_add" : "customer_unknown",
          senderAddress: s.address,
          customerId: matchedCustomerId,
          customerName: matchedCustomerName || v.company_guess || null,
          proposed,
          evidence: {
            subject: s.latest.subject,
            receivedAt: s.latest.receivedDateTime,
            messageId: s.latest.id,
            reason: v.reason,
          },
          confidence: v.confidence,
        });
        if (queued) result.queuedForReview++;
      } else if (needsReview) {
        result.queuedForReview++;
      }
    }
  }

  // ── Phase 3: the digest and the action items ───────────────────────────
  if (isAnalysisConfigured()) {
    const summary = await summarizeDayGuarded({
      received: received.map((m) => ({
        subject: m.subject,
        from: m.from?.address ?? "(unknown)",
        preview: m.bodyPreview,
        at: m.receivedDateTime.slice(0, 16).replace("T", " "),
      })),
      sent: sent.map((m) => ({
        subject: m.subject,
        to: m.toRecipients[0]?.address ?? "(unknown)",
        at: m.sentDateTime.slice(0, 16).replace("T", " "),
      })),
      outcome: {
        added: result.autoAdded.length,
        review: result.queuedForReview,
        skipped: result.skipped,
      },
    });

    if (summary && !dryRun) {
      const today = dayKey(new Date());
      const assignees = employee ? [employee.name] : [];

      /*
       * Action items first, so the digest can say how many there are.
       *
       * Only things still live become cards. A thread that concluded inside
       * the window is reported in the digest text instead - putting a card
       * in Done for work the board never tracked reads as noise, and the
       * user asked to know what was done, not to be handed a receipt for it.
       */
      for (const item of summary.action_items) {
        if (item.state === "done") continue;
        /*
         * Keyed on the conversation it came from, never on anything the
         * model wrote.
         *
         * Two earlier attempts failed, both measured. Keying on the title
         * gave 14 cards for 7 commitments, because two models phrase the
         * same job differently. Keying on the model's quoted subject line
         * still duplicated, because the quoting itself drifts and the model
         * does not surface the same set of items twice running.
         *
         * So the identity is Graph's own `conversationId` for the message
         * the item cites - a thread id we did not invent and the model
         * cannot paraphrase. One commitment per thread is also the right
         * granularity: a reply on the same thread is the same job.
         *
         * The subject hash stays as a fallback for an out-of-range index,
         * which is imperfect but better than dropping the item.
         */
        const cited = received[item.source_index - 1];
        const key = cited?.conversationId
          ? `conv:${cited.conversationId}`
          : `subj:${item.evidence_subject.trim().toLowerCase()}`;
        const id = `email-action-${hashId(`${mailbox}|${key}`)}`;
        const participants = colleaguesOnThread(cited, mailbox);
        // Never rewrite a card somebody may have moved or edited.
        if (await taskExists(sb, id)) continue;

        const card: KanbanCard = {
          id,
          type: "task",
          title: item.title.slice(0, 120),
          description: [
            item.detail,
            "",
            `From the email: "${item.evidence_subject}"`,
            item.state === "waiting_on_us" ? "Waiting on us." : "Waiting on them.",
            "",
            `Raised automatically from ${mailbox} on ${today}.`,
          ].join("\n"),
          column: item.state === "waiting_on_us" ? "backlog" : "in-progress",
          priority: item.priority,
          assignees,
          dueDate: "",
          dueDateTbd: true,
          tags: ["email", item.state === "waiting_on_us" ? "needs-reply" : "awaiting-them"],
          // Whoever else at Atlantis was on this thread can see the card it
          // produced - read-only, enforced in
          // supabase/migration-task-visibility.sql. Without this a task
          // raised off a mail three people were copied on would be visible
          // to exactly one of them.
          ...(participants.length ? { participants } : {}),
          ...(item.company ? { company: item.company } : {}),
          ...(employee ? { createdBy: employee.employeeId } : {}),
        };
        await upsertTaskCard(sb, card);
        result.actionItems++;
      }

      const doneItems = summary.action_items.filter((i) => i.state === "done");
      const digestId = `email-digest-${hashId(mailbox)}-${today}`;
      const digestCard: KanbanCard = {
        id: digestId,
        type: "task",
        title: `Mailbox digest — ${prettyDay(today)}`,
        description: [
          summary.summary,
          "",
          "Activity",
          `• Contacts added: ${result.autoAdded.length}${
            result.autoAdded.length ? ` (${result.autoAdded.map((a) => a.customer).join(", ")})` : ""
          }`,
          `• Awaiting your review: ${result.queuedForReview}`,
          `• Action items raised: ${result.actionItems}`,
          `• Senders skipped as known or automated: ${result.skipped}`,
          ...(doneItems.length
            ? ["", "Concluded in this window", ...doneItems.map((i) => `• ${i.title}`)]
            : []),
          ...(notes.length ? ["", "Notes", ...notes.map((n) => `• ${n}`)] : []),
          "",
          `Covers ${received.length} received and ${sent.length} sent messages since ${prettyMoment(windowFrom)}.`,
        ].join("\n"),
        column: "review",
        priority: "low",
        assignees,
        dueDate: "",
        dueDateTbd: true,
        tags: ["email", "digest"],
        ...(employee ? { createdBy: employee.employeeId } : {}),
      };
      await upsertTaskCard(sb, digestCard);
      result.digestTaskId = digestId;
    } else if (!summary) {
      notes.push("No digest was produced for this window.");
    }
  } else {
    notes.push("Digest skipped - ANTHROPIC_API_KEY is not set.");
  }

  /*
   * Where the next run starts.
   *
   * Normally "now". But if anything was left undecided, rewind to just
   * before the oldest of those messages so the next run sees them again.
   * The window therefore stops growing only once the backlog clears, which
   * is the right incentive: a missing API key shows up as a window that
   * keeps widening, not as contacts that quietly vanished.
   */
  const oldestDeferred = deferred
    .map((d) => d.latest.receivedDateTime)
    .filter(Boolean)
    .sort()[0];
  const nextCursor =
    oldestDeferred && oldestDeferred < runStartedAt
      ? new Date(Date.parse(oldestDeferred) - 1000).toISOString()
      : runStartedAt;
  if (oldestDeferred) {
    notes.push(`Next run rewinds to ${nextCursor.slice(0, 16).replace("T", " ")} to retry undecided senders.`);
  }

  // Drained after every model call this run has made, including the ones that
  // failed - a refused or errored call is still billed for its input, so
  // leaving it out would understate the cost in exactly the case worth seeing.
  const spent = takeUsage();
  if (spent.calls > 0) {
    result.usage = spent;
    notes.push(
      `Model: ${spent.calls} call(s), ${spent.inputTokens + spent.cacheReadTokens} in / ` +
        `${spent.outputTokens} out, $${spent.costUsd.toFixed(4)}.`,
    );
  }

  if (!dryRun) {
    await setScanState(sb, mailbox, { lastScannedAt: nextCursor, lastResult: { ...result } });
  }
  return result;

  /** summarizeDay, but a failure is a note rather than the end of the run. */
  async function summarizeDayGuarded(opts: Parameters<typeof summarizeDay>[0]) {
    try {
      return await summarizeDay(opts);
    } catch (err) {
      notes.push(`Digest failed: ${err instanceof Error ? err.message : "error"}`);
      return null;
    }
  }
}

import "server-only";

import { z } from "zod";
import { createClient } from "@supabase/supabase-js";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";

import { client, isAnalysisConfigured, record } from "@/lib/email-intel/analyze";
import { factsFor } from "@/lib/email-intel/facts";
import { getMessageText, isMissingMailbox, listMessages, type GraphMessage } from "@/lib/microsoft/graph";
import { isMissingTable, raiseRequest, type PortOutKind } from "@/lib/db/port-out";

/**
 * Finding the two emails that start a port-out.
 *
 * A customer asking for their numbers back, or asking to cancel, is rare and
 * expensive to miss: the last three went unanswered for eleven days. This
 * reads the same inboxes the support agent does, finds those asks, and raises
 * a request for a person to approve. It sends nothing itself.
 *
 * Deliberately a separate pass from the support agent rather than a field on
 * its draft schema. The support agent only looks at senders it can place
 * against a customer with facts on file; a port-out from a sender we cannot
 * place is exactly the one a person needs to see, so this has to run on mail
 * the support agent skips - including the shared mailboxes, where these
 * actually land and where nobody wants automatic reply drafting.
 */

// Two models, same reason as the digest: the gate is a cheap read of short
// text, so it runs on Haiku.
const DETECT_MODEL = "claude-haiku-5-5";

/** How far back a scan looks when nothing more specific is asked for. */
const LOOKBACK_HOURS = 36;

/** Threads one scan will spend a model call on. */
const MAX_CLASSIFY = 12;

/**
 * The cheap gate.
 *
 * Nothing reaches the model that does not contain one of these. A port-out or
 * cancellation always says so in words - there is no polite way to ask for
 * your numbers back without naming them - and this keeps the model off the
 * ~95% of inbox traffic that is invoices, alerts and ordinary support.
 */
const TRIGGER =
  /\b(port[\s-]?out|porting|port\s+pin|portout|transfer(?:ring)?\s+(?:our|my|the)?\s*(?:numbers?|lines?|service)|lnp|losing\s+carrier|cancel(?:l?ing|l?ation)?|disconnect|terminate\s+(?:our|my|the)|discontinue|close\s+(?:our|my)\s+account)\b/i;

const VerdictSchema = z.object({
  kind: z
    .enum(["port_out", "cancellation", "none"])
    .describe(
      "port_out: they want their phone numbers moved to another provider, or ask for a port-out PIN, CSR or account number. cancellation: they want a service stopped with no numbers leaving. none: anything else, including us discussing a cancellation internally, a vendor cancelling on us, or a customer asking a question about a cancellation that already happened.",
    ),
  asked: z
    .string()
    .describe("What they want, in one line a reviewer can read at a glance. Quote their own words where you can."),
  customer_name: z
    .string()
    .describe("The company the request is about, if the message names one. Empty string if it does not."),
  confidence: z
    .enum(["clear", "unsure"])
    .describe("clear: they plainly asked for this. unsure: it could be read another way."),
});

const BatchSchema = z.object({
  verdicts: z.array(
    VerdictSchema.extend({
      ref: z.number().describe("The number of the message this verdict is for."),
    }),
  ),
});

const SYSTEM = `You read email sent to Atlantis Utility, a telecoms and network
provider, and find the messages where a customer is asking to leave.

Two things matter, and nothing else:

  port_out     They want their phone numbers moved to another provider. They
               may ask for a "port-out PIN", a "porting PIN", a CSR, a
               "Customer Service Record", an account number or a PIN - all of
               these are the same ask. They may also just say they are moving
               to another provider and need their numbers.

  cancellation They want a service stopped and no numbers are leaving.
               Internet, a backup line, an ATA, a location closing down.

Say none for everything else. In particular say none when:

  - the message is from a colleague at Atlantis, not a customer
  - a vendor is cancelling something on us, rather than a customer cancelling
    something of ours
  - the cancellation already happened and they are asking about billing,
    timing or a refund
  - somebody is forwarding or discussing a request rather than making one
  - it is an automated notice

Read the whole message before deciding. A thread where the customer asks to
cancel one location and chats about three others is still a cancellation.

Be exact in "asked". A reviewer reads that line and nothing else before
deciding whether to send a cancellation form, so it has to carry the specific
thing: which service, which location, which numbers, if they said.`;

export interface DetectResult {
  mailbox: string;
  scanned: number;
  gated: number;
  classified: number;
  raised: number;
  notes: string[];
}

function db() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  });
}

const INTERNAL = /@atlantisutility\.com$/i;

/** Their own words, with the quoted history below cut off. */
function ownWords(text: string): string {
  const cut = text.search(/\n\s*(-{3,}\s*Original Message|From:\s|On .{5,60} wrote:)/);
  return (cut > 0 ? text.slice(0, cut) : text).trim();
}

/**
 * One mailbox's worth of looking.
 *
 * Every failure is caught and reported rather than thrown: this runs inside
 * the same cron as the digest and the drafts, and a Graph hiccup on one
 * mailbox must not take down the rest of the run.
 */
export async function runDetect(
  mailbox: string,
  opts: { lookbackHours?: number; dryRun?: boolean } = {},
): Promise<DetectResult> {
  const box = mailbox.toLowerCase();
  const out: DetectResult = { mailbox: box, scanned: 0, gated: 0, classified: 0, raised: 0, notes: [] };

  if (!isAnalysisConfigured()) {
    out.notes.push("no model configured");
    return out;
  }

  const hours = Math.max(1, Math.min(opts.lookbackHours ?? LOOKBACK_HOURS, 24 * 90));
  const since = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();

  let inbox: GraphMessage[];
  try {
    inbox = await listMessages({ mailbox: box, folder: "inbox", since, top: 100, maxPages: 3 });
  } catch (e) {
    if (isMissingMailbox(e)) {
      out.notes.push("no mailbox");
      return out;
    }
    out.notes.push(`inbox read failed: ${(e as Error).message.slice(0, 120)}`);
    return out;
  }
  out.scanned = inbox.length;

  // Newest message per thread. A customer who chases twice is one request.
  const byThread = new Map<string, GraphMessage>();
  for (const m of inbox) {
    const prev = byThread.get(m.conversationId);
    if (!prev || m.receivedDateTime > prev.receivedDateTime) byThread.set(m.conversationId, m);
  }

  const sb = db();

  // ── The cheap gate ──────────────────────────────────────────────────────
  const candidates: { msg: GraphMessage; body: string }[] = [];
  for (const [, m] of [...byThread.entries()].sort((a, b) =>
    b[1].receivedDateTime.localeCompare(a[1].receivedDateTime),
  )) {
    const sender = m.from?.address ?? "";
    if (!sender || INTERNAL.test(sender)) continue;
    if (candidates.length >= MAX_CLASSIFY) break;

    // Subject and preview first: both are already in hand, so a thread that
    // trips the gate on them costs no extra Graph call at all.
    const cheap = `${m.subject}\n${m.bodyPreview}`;
    if (!TRIGGER.test(cheap)) continue;

    let body = "";
    try {
      body = ownWords(await getMessageText(box, m.id));
    } catch {
      body = m.bodyPreview;
    }
    if (body.length < 15) continue;
    candidates.push({ msg: m, body });
  }
  out.gated = candidates.length;
  if (candidates.length === 0) return out;

  // ── The model ───────────────────────────────────────────────────────────
  const lines = candidates.map(({ msg, body }, i) =>
    [
      `## Message ${i + 1}`,
      `From: ${msg.from?.name || ""} <${msg.from?.address ?? ""}>`,
      `Subject: ${msg.subject}`,
      `Received: ${msg.receivedDateTime.slice(0, 16).replace("T", " ")}`,
      "",
      body.slice(0, 2500),
    ].join("\n"),
  );

  let verdicts: z.infer<typeof BatchSchema>["verdicts"] = [];
  try {
    const res = await client().messages.parse({
      model: DETECT_MODEL,
      max_tokens: 8000,
      system: SYSTEM,
      // A yes/no against a written rubric. Depth here buys nothing and is
      // billed as output.
      output_config: { effort: "low", format: zodOutputFormat(BatchSchema) },
      messages: [
        {
          role: "user",
          content: `Read these ${candidates.length} messages.\n\n${lines.join("\n\n")}`,
        },
      ],
    });
    record(DETECT_MODEL, res.usage);
    if (res.stop_reason !== "refusal") verdicts = res.parsed_output?.verdicts ?? [];
  } catch (e) {
    out.notes.push(`model failed: ${(e as Error).message.slice(0, 120)}`);
    return out;
  }
  out.classified = candidates.length;

  // ── Raise what it found ─────────────────────────────────────────────────
  for (const v of verdicts) {
    const c = candidates[v.ref - 1];
    // Only accept a verdict for a message we actually asked about: a
    // hallucinated reference must not become a request.
    if (!c) continue;
    if (v.kind === "none") continue;

    const sender = (c.msg.from?.address ?? "").toLowerCase();

    // Who is it about? The address is authoritative where it places; the
    // model's reading of the body is the fallback, and a request nobody can
    // place is still raised, because that is the one a person must see.
    let customerId: string | null = null;
    let customerName: string | null = v.customer_name.trim() || null;
    try {
      const facts = await factsFor(sender);
      if (facts.customerId) {
        customerId = facts.customerId;
        customerName = facts.customerName ?? customerName;
      }
    } catch {
      /* unplaced; the card says so */
    }

    if (opts.dryRun) {
      out.raised += 1;
      out.notes.push(
        `would raise ${v.kind} - ${customerName ?? "unplaced"} - ${v.asked.slice(0, 70)}${v.confidence === "unsure" ? " [unsure]" : ""}`,
      );
      continue;
    }

    const res = await raiseRequest(sb, {
      mailbox: box,
      conversationId: c.msg.conversationId,
      messageId: c.msg.id,
      subject: c.msg.subject,
      requesterEmail: sender,
      requesterName: c.msg.from?.name ?? null,
      asked: v.confidence === "unsure" ? `${v.asked} (the agent was unsure about this one)` : v.asked,
      customerId,
      customerName,
      kind: v.kind as PortOutKind,
      // Pre-filled with whoever wrote, and editable on the card. The people
      // who know whether they are the authorized contact are the two who read
      // the mail, so the agent proposes and a person confirms.
      recipientEmail: sender,
      recipientName: c.msg.from?.name ?? null,
    });

    if (res.error) {
      out.notes.push(
        isMissingTable(res.error)
          ? "port_out_requests is not migrated yet - nothing raised"
          : `raise failed: ${res.error.slice(0, 100)}`,
      );
      // A missing table is the same answer for every row in this run.
      if (isMissingTable(res.error)) return out;
      continue;
    }
    if (res.created) out.raised += 1;
  }

  return out;
}

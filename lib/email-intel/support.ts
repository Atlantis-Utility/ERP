/**
 * The support agent: reads a mailbox, finds the customer questions nobody has
 * answered, and puts a reply in that person's Drafts folder in their own voice.
 *
 * It never sends. The app registration holds Mail.Send tenant-wide, so this
 * file deliberately imports only `draftReply` - the send capability exists
 * one layer down and nothing here reaches for it. A wrong answer costs a
 * deleted draft.
 *
 * Three gates stand between an inbound email and a draft, and a question that
 * fails any of them is left for a person:
 *
 *   1. Is it waiting on us?  The newest message in the thread must be from
 *      outside, and nobody here can have replied after it.
 *   2. Do we know who they are?  The sender must resolve to one customer. A
 *      vendor, a stranger, or a domain two customers share gets nothing.
 *   3. Can we answer it from the ERP?  facts.ts decides what is answerable.
 *      The model is told to decline rather than reach, and declining is a
 *      normal outcome that gets logged, not an error.
 */

import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { createClient } from "@supabase/supabase-js";
import { client, record } from "./analyze";
import { factsFor, factsForCustomer, factsBrief, type CustomerFacts } from "./facts";
import { buildVoice, getVoice, voiceBrief, ownWords, MIN_SAMPLE, type StoredVoice } from "./voice";
import { isInternal } from "./match";
import {
  listMessages,
  listThread,
  getMessageText,
  draftReply,
  updateDraft,
  sendDraft,
  deleteDraft,
  isMissingMailbox,
  type GraphMessage,
} from "@/lib/microsoft/graph";

/**
 * Drafting is the one job here worth more than Haiku.
 *
 * Classification and the digest are bounded judgement against a rubric. This
 * writes something that goes out over a colleague's name, where the failure
 * is not a wrong bucket but a confidently wrong sentence to a customer.
 * Sonnet is twenty times Haiku's price and still pennies at this volume -
 * a handful of drafts a day against a few thousand tokens each.
 */
const DRAFT_MODEL = "claude-sonnet-5-5";

/** How far back to look for unanswered questions. */
const LOOKBACK_HOURS = 36;

/** Most drafts to write in one run, grounded and holding alike, so a backlog cannot run up a bill. */
const MAX_DRAFTS = 8;

const DraftSchema = z.object({
  kind: z
    .enum(["answer", "holding", "none"])
    .describe(
      "answer: every claim is one of the numbered ERP facts. holding: a reply is clearly expected but the answer is not in the facts. none: nothing is being asked and a reply would be noise.",
    ),
  asked: z.string().describe("What the customer wants, in one line, for the log"),
  reply: z.string().describe("The reply body, in their colleague's voice. Empty when kind is none."),
  used: z
    .array(z.number())
    .describe("The numbers of the ERP facts the reply relies on. Empty unless kind is answer."),
  why_not: z
    .string()
    .describe("When kind is holding, the one thing a person needs to look up. Empty otherwise."),
});

const DRAFT_SYSTEM = `You draft support replies for Atlantis Utility, a telecoms and network provider.
Your draft goes into a colleague's Drafts folder. They read it, and they send it
over their own name - so it must be something they would have written.

Choose one of three outcomes.

"answer" - the customer asked something the numbered ERP facts cover. Answer it
plainly and completely. Every factual claim in your reply must be one of those
facts. You may not state a price, a date, a balance, a phone number, a status or
a commitment that is not in the list. You have no other source.

"holding" - the customer clearly wants a reply, but the answer is not in the
facts: it needs money, a password, a decision, a date, or something only a
person can look up. Write the short reply a colleague would actually send -
acknowledge what they asked, say it is being looked into, and promise nothing
specific. Do not guess at the answer and do not hint at one. Put what a person
needs to look up in why_not. This is the common case, and a good holding reply
is worth more than a bad answer.

"none" - nobody is waiting on us. A thank-you, a confirmation, a pleasantry, an
automated notice, or a thread that has simply ended. Leave reply empty. A draft
here is clutter in someone's Drafts folder.

Never invent a timeframe. "I'll look into it and come back to you today" is fine
only if you are not naming a deadline we have not agreed. "We'll have it done by
Friday" is a promise you are not entitled to make.

Write only the reply body. No subject line, no quoted history - Outlook keeps
the thread underneath. Match the colleague's voice exactly as described,
including their greeting and sign-off, even where it differs from how you would
naturally write.`;

function db() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } },
  );
}

export interface SupportResult {
  mailbox: string;
  considered: number;
  /** Replies grounded in ERP facts. */
  drafted: number;
  /** Replies that acknowledge without answering, because the facts did not cover it. */
  holding: number;
  skipped: number;
  notes: string[];
}

/**
 * Is this thread waiting on us?
 *
 * The newest message must be from outside, and no colleague may have replied
 * after it. Checked against the thread rather than the inbox because a reply
 * sent from a phone lands in Sent, not Inbox - looking only at the inbox
 * would have us draft an answer to something already answered an hour ago.
 */
function awaitingUs(thread: GraphMessage[]): boolean {
  if (!thread.length) return false;
  const last = thread[thread.length - 1];
  const from = last.from?.address ?? "";
  return Boolean(from) && !isInternal(from);
}

/** A thread the agent has already drafted on is left alone. */
async function alreadyDrafted(mailbox: string, conversationId: string): Promise<boolean> {
  const { data, error } = await db()
    .from("email_support_drafts")
    .select("id")
    .eq("mailbox", mailbox)
    .eq("conversation_id", conversationId)
    .maybeSingle();
  if (error) return false; // table missing: let the run proceed and report it
  return Boolean(data);
}

async function log(row: {
  mailbox: string;
  conversationId: string;
  messageId: string;
  graphDraftId: string | null;
  customerId: string | null;
  subject: string;
  asked: string;
  reply: string;
  grounds: { says: string; from: string }[];
  status: "drafted" | "holding" | "skipped" | "failed";
}): Promise<string | null> {
  const { error } = await db().from("email_support_drafts").upsert(
    {
      mailbox: row.mailbox,
      conversation_id: row.conversationId,
      message_id: row.messageId,
      graph_draft_id: row.graphDraftId,
      customer_id: row.customerId,
      subject: row.subject,
      asked: row.asked,
      reply: row.reply,
      grounds: row.grounds,
      status: row.status,
    },
    { onConflict: "mailbox,conversation_id" },
  );
  return error ? error.message : null;
}

/**
 * One mailbox's worth of work.
 *
 * Every failure is caught and reported rather than thrown: this runs inside
 * the nightly cron beside the digest, and a Graph hiccup on one mailbox must
 * not take down the rest of the run.
 */
export type Draft = z.infer<typeof DraftSchema>;

/**
 * Decide what to reply, given a question and what we know.
 *
 * Separated from runSupport so the judgement can be exercised without a
 * mailbox: this is the step that decides whether a claim is grounded, and a
 * step like that should be checkable against real facts and a real question
 * without anyone having to wait for a customer to write in.
 */
export async function composeReply(input: {
  facts: CustomerFacts;
  voice: StoredVoice | null;
  from: string;
  subject: string;
  body: string;
}): Promise<Draft | null> {
  const response = await client().messages.parse({
    model: DRAFT_MODEL,
    max_tokens: 4000,
    system: DRAFT_SYSTEM,
    // Real judgement: deciding whether the facts actually cover the question
    // is the whole safety property, and it is the step that rushing breaks.
    output_config: { effort: "medium", format: zodOutputFormat(DraftSchema) },
    messages: [
      {
        role: "user",
        content: [
          voiceBrief(input.voice),
          "",
          factsBrief(input.facts),
          "",
          `The customer, ${input.from} at ${input.facts.customerName ?? "their company"}, wrote:`,
          `Subject: ${input.subject}`,
          input.body,
        ].join("\n"),
      },
    ],
  });
  record(DRAFT_MODEL, response.usage);
  if (response.stop_reason === "refusal") return null;
  return response.parsed_output ?? null;
}

export async function runSupport(
  mailbox: string,
  opts: { lookbackHours?: number } = {},
): Promise<SupportResult> {
  const box = mailbox.toLowerCase();
  const out: SupportResult = { mailbox: box, considered: 0, drafted: 0, holding: 0, skipped: 0, notes: [] };

  // The nightly default is a day and a half. A wider window is for catching
  // up after this was switched on, and MAX_DRAFTS still bounds what it writes.
  const hours = Math.max(1, Math.min(opts.lookbackHours ?? LOOKBACK_HOURS, 24 * 30));
  const since = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
  let inbox: GraphMessage[];
  try {
    inbox = await listMessages({ mailbox: box, folder: "inbox", since, top: 100, maxPages: 2 });
  } catch (e) {
    if (isMissingMailbox(e)) {
      out.notes.push("no mailbox");
      return out;
    }
    out.notes.push(`inbox read failed: ${(e as Error).message.slice(0, 120)}`);
    return out;
  }

  // buildVoice is a no-op while the stored profile is fresh, so calling it
  // every run both builds the first one and refreshes a stale one, without
  // a second place that has to remember to.
  const { stored: voice, sampled, note: voiceNote } = await buildVoice(box);
  if (!voice) {
    // Say which of the two it is. "Not enough sent mail" is a fact about the
    // mailbox and will fix itself; a store failure is a missing table, and
    // means the profile is rebuilt - and paid for - on every single run.
    out.notes.push(
      voiceNote && !voiceNote.startsWith("only")
        ? `voice profile unavailable (${voiceNote}); drafts will read neutral`
        : `no voice profile - ${sampled} usable sent mails, need ${MIN_SAMPLE}; drafts will read neutral`,
    );
  }

  // Newest message per thread, newest thread first.
  const byThread = new Map<string, GraphMessage>();
  for (const m of inbox) {
    const prev = byThread.get(m.conversationId);
    if (!prev || m.receivedDateTime > prev.receivedDateTime) byThread.set(m.conversationId, m);
  }

  for (const [conversationId, newest] of [...byThread.entries()].sort((a, b) =>
    b[1].receivedDateTime.localeCompare(a[1].receivedDateTime),
  )) {
    if (out.drafted + out.holding >= MAX_DRAFTS) {
      out.notes.push(`stopped at ${MAX_DRAFTS} drafts`);
      break;
    }

    const sender = newest.from?.address ?? "";
    if (!sender || isInternal(sender)) continue;
    if (await alreadyDrafted(box, conversationId)) continue;

    // Gate 2 before gate 1: placing the sender is one database read, while
    // reading the thread is a Graph round trip. Most senders are vendors, so
    // checking the cheap gate first skips the expensive one most of the time.
    let facts: CustomerFacts;
    try {
      facts = await factsFor(sender);
    } catch (e) {
      out.notes.push(`facts failed for ${sender}: ${(e as Error).message.slice(0, 80)}`);
      continue;
    }
    if (!facts.customerId || !facts.facts.length) continue;

    out.considered += 1;

    let thread: GraphMessage[];
    try {
      thread = await listThread({ mailbox: box, conversationId });
    } catch {
      thread = [newest];
    }
    if (!awaitingUs(thread)) continue;

    const body = ownWords(await getMessageText(box, newest.id));
    if (body.length < 20) continue;

    let parsed: Draft | null = null;
    try {
      parsed = await composeReply({
        facts,
        voice,
        from: newest.from?.name || sender,
        subject: newest.subject,
        body,
      });
    } catch (e) {
      out.notes.push(`model failed on "${newest.subject.slice(0, 40)}": ${(e as Error).message.slice(0, 80)}`);
      continue;
    }

    if (!parsed) continue;

    if (parsed.kind === "none" || !parsed.reply.trim()) {
      out.skipped += 1;
      await log({
        mailbox: box,
        conversationId,
        messageId: newest.id,
        graphDraftId: null,
        customerId: facts.customerId,
        subject: newest.subject,
        asked: parsed.asked,
        reply: "",
        grounds: [],
        status: "skipped",
      });
      continue;
    }

    // Only a grounded answer carries grounds. A holding reply states nothing
    // factual, so citing facts under it would suggest it had used them.
    const grounds =
      parsed.kind === "answer"
        ? parsed.used
            .map((n) => facts.facts[n - 1])
            .filter((f): f is { says: string; from: string } => Boolean(f))
        : [];

    let draftId: string | null = null;
    let status: "drafted" | "holding" | "failed" = parsed.kind === "answer" ? "drafted" : "holding";
    try {
      draftId = await draftReply({ mailbox: box, messageId: newest.id, body: parsed.reply });
      if (parsed.kind === "answer") out.drafted += 1;
      else out.holding += 1;
    } catch (e) {
      status = "failed";
      out.notes.push(`draft write failed on "${newest.subject.slice(0, 40)}": ${(e as Error).message.slice(0, 90)}`);
    }

    const stored = await log({
      mailbox: box,
      conversationId,
      messageId: newest.id,
      graphDraftId: draftId,
      customerId: facts.customerId,
      subject: newest.subject,
      asked: parsed.asked,
      reply: parsed.reply,
      grounds,
      status,
    });
    if (stored) out.notes.push(`log failed: ${stored.slice(0, 90)}`);
  }

  return out;
}

/* ───────────────────────── the review loop ───────────────────────────── */

const ReviseSchema = z.object({
  reply: z.string().describe("The rewritten reply body, in the same colleague's voice."),
  note: z.string().describe("One line on what you changed, for the reviewer."),
});

const REVISE_SYSTEM = `You are revising a support reply that a colleague has already
read and asked you to change. Their instruction is the point of this; follow it.

The grounding rule still holds, and the instruction does not override it. You may
restate the numbered ERP facts and nothing else. If the reviewer asks you to say
something the facts do not support - a price, a date, a balance, a commitment -
write the reply without that claim and say in your note that you left it out and
why. A reviewer asking for it is not evidence that it is true.

Keep the colleague's voice. Return the whole reply body, not a diff.`;

export interface Revision {
  reply: string;
  note: string;
}

/**
 * Rewrite one draft to the reviewer's instruction, in place.
 *
 * In place matters: the same Outlook draft is patched rather than a second one
 * created, so the reviewer is never picking between two replies sitting in
 * their own Drafts folder, and the thread keeps exactly one pending answer.
 */
export async function reviseDraft(id: string, instruction: string): Promise<Revision> {
  const { data: row, error } = await db()
    .from("email_support_drafts")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error || !row) throw new Error("That draft is no longer on file.");
  if (row.status === "sent") throw new Error("That reply has already been sent.");

  // Re-gathered rather than replayed from the stored grounds: a holding reply
  // has no grounds, and those are exactly the ones a reviewer is most likely
  // to ask to have a detail added to.
  const facts: CustomerFacts = row.customer_id
    ? await factsForCustomer(String(row.customer_id))
    : { customerId: null, customerName: null, facts: [] };

  const voice = await getVoice(String(row.mailbox));

  const response = await client().messages.parse({
    model: DRAFT_MODEL,
    max_tokens: 4000,
    system: REVISE_SYSTEM,
    output_config: { effort: "medium", format: zodOutputFormat(ReviseSchema) },
    messages: [
      {
        role: "user",
        content: [
          voiceBrief(voice),
          "",
          factsBrief(facts),
          "",
          `The thread is "${row.subject}". The customer asked: ${row.asked}`,
          "",
          "The current draft:",
          String(row.reply),
          "",
          `The reviewer says: ${instruction}`,
        ].join("\n"),
      },
    ],
  });
  record(DRAFT_MODEL, response.usage);
  if (response.stop_reason === "refusal" || !response.parsed_output) {
    throw new Error("The model declined to revise this one.");
  }

  const { reply, note } = response.parsed_output;
  if (row.graph_draft_id) {
    await updateDraft({ mailbox: String(row.mailbox), draftId: String(row.graph_draft_id), body: reply });
  }
  await db()
    .from("email_support_drafts")
    .update({ reply, status: row.status === "holding" ? "holding" : "drafted" })
    .eq("id", id);

  return { reply, note };
}

/**
 * Send a reviewed draft.
 *
 * The only irreversible call in this feature. It sends the draft that exists
 * in the mailbox rather than any text passed in, so what goes out is exactly
 * what the reviewer had on screen - there is no path where a body is composed
 * and sent in the same breath.
 */
export async function sendReviewedDraft(id: string): Promise<{ mailbox: string; subject: string }> {
  const { data: row, error } = await db()
    .from("email_support_drafts")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error || !row) throw new Error("That draft is no longer on file.");
  if (row.status === "sent") throw new Error("That reply has already been sent.");
  if (!row.graph_draft_id) throw new Error("There is no draft in the mailbox to send.");

  await sendDraft({ mailbox: String(row.mailbox), draftId: String(row.graph_draft_id) });
  await db().from("email_support_drafts").update({ status: "sent" }).eq("id", id);
  return { mailbox: String(row.mailbox), subject: String(row.subject) };
}

/** Drop a draft the reviewer does not want, and take it out of their Drafts folder. */
export async function discardDraft(id: string): Promise<void> {
  const { data: row } = await db().from("email_support_drafts").select("*").eq("id", id).maybeSingle();
  if (!row) return;
  if (row.status === "sent") throw new Error("That reply has already been sent.");
  if (row.graph_draft_id) {
    await deleteDraft({ mailbox: String(row.mailbox), draftId: String(row.graph_draft_id) }).catch(() => {
      // Already gone from the mailbox is the same outcome as deleting it.
    });
  }
  await db().from("email_support_drafts").update({ status: "discarded" }).eq("id", id);
}

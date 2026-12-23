/**
 * The judgement half: what the rules in match.ts cannot decide.
 *
 * Two calls a night, both narrow on purpose.
 *
 *   classifySenders  is the one that keeps this cheap. It sees only senders
 *     the rules could not settle, and every answer is cached in
 *     email_sender_verdicts, so a sender is paid for once and never again.
 *     At a measured 135 distinct senders a month - most of them recurring -
 *     the steady state is a handful of new addresses a day.
 *
 *   summarizeDay     reads the day's subject lines and writes the digest and
 *     the action items. Bounded by the day, not by the mailbox.
 *
 * The support agent (voice.ts, support.ts) adds two more, and uses this
 * module's `client` and `record` rather than building its own: the point of
 * takeUsage is that one number covers everything this feature spends, so a
 * second client somewhere else would quietly stop being counted.
 *
 * Both use structured outputs rather than asking for JSON in prose, so a
 * malformed answer is a parse failure we can see instead of a string that
 * looks fine until it is indexed.
 *
 * On refusal: a refused batch is not retried on another model. The whole
 * point of the review queue is that "we could not decide" is an acceptable
 * outcome with somewhere to go - so a refusal degrades to exactly that,
 * which is both safer and cheaper than a second opinion nobody asked for.
 */

import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";

/**
 * Which model does which job.
 *
 * Haiku 5.5 for both, at $0.10/$0.50 per million tokens against Opus 5.5's
 * $4/$20 - a fortyfold difference for work that is mostly bounded judgement
 * against a written rubric, which is what a small model is for.
 *
 * Split into two constants rather than one because the two jobs are not
 * equally hard. Classification is "which of four buckets, and copy the
 * signature out", and a cheap model does that as well as an expensive one.
 * The digest has to read a day of mail and decide what is still outstanding,
 * which is genuine judgement. If the summaries start reading thin or the
 * action items drift toward restating notifications, raise DIGEST_MODEL to
 * `claude-sonnet-5-5` and leave classification where it is - that is the
 * upgrade worth paying for, and it is one word.
 */
const CLASSIFY_MODEL = "claude-haiku-5-5";
const DIGEST_MODEL = "claude-haiku-5-5";

export function isAnalysisConfigured(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

/**
 * What the run cost.
 *
 * Published prices, in dollars per million tokens. Cache reads bill at a
 * tenth of input and cache writes at one and a quarter, which is why they
 * are counted separately rather than folded into the input figure.
 *
 * A model missing from this table is priced at zero rather than guessed, so
 * an unpriced model shows as $0.00 against a real token count - visibly
 * wrong, instead of plausibly wrong.
 */
const PRICE_PER_MTOK: Record<string, { input: number; output: number }> = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-opus-5-5": { input: 4, output: 20 },
};

export interface ModelUsage {
  calls: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  costUsd: number;
}

const zeroUsage = (): ModelUsage => ({
  calls: 0,
  inputTokens: 0,
  cacheReadTokens: 0,
  outputTokens: 0,
  costUsd: 0,
});

let pending: ModelUsage = zeroUsage();

export function record(model: string, usage: Anthropic.Usage | undefined): void {
  if (!usage) return;
  const price = PRICE_PER_MTOK[model] ?? { input: 0, output: 0 };
  const input = usage.input_tokens ?? 0;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  const output = usage.output_tokens ?? 0;

  pending.calls += 1;
  pending.inputTokens += input + cacheWrite;
  pending.cacheReadTokens += cacheRead;
  pending.outputTokens += output;
  pending.costUsd +=
    (input / 1e6) * price.input +
    (cacheWrite / 1e6) * price.input * 1.25 +
    (cacheRead / 1e6) * price.input * 0.1 +
    (output / 1e6) * price.output;
}

/**
 * Drain the accumulated usage. run.ts calls this once per mailbox and stores
 * the result alongside the run, so the cost of this feature is a number in
 * the database rather than an estimate from a pricing page.
 */
export function takeUsage(): ModelUsage {
  const drained = pending;
  pending = zeroUsage();
  return drained;
}

/**
 * The API client.
 *
 * `ANTHROPIC_WORKSPACE_ID` is optional and exists for one specific key type.
 * A key created at the organization level rather than inside a workspace is
 * valid but unscoped, and every request on it returns:
 *
 *   400 This API key is not scoped to a workspace, so this request must
 *       include the anthropic-workspace-id header
 *
 * which reads like a broken key and is not. Setting the workspace id here
 * fixes it without replacing the key; a key created inside a workspace needs
 * nothing and this stays unset.
 */
export function client(): Anthropic {
  const workspaceId = process.env.ANTHROPIC_WORKSPACE_ID?.trim();
  return new Anthropic(
    workspaceId ? { defaultHeaders: { "anthropic-workspace-id": workspaceId } } : {},
  );
}

// ── Sender classification ────────────────────────────────────────────────

const SenderVerdictSchema = z.object({
  address: z.string().describe("The sender address, copied back exactly"),
  kind: z
    .enum(["contact", "automated", "vendor", "unknown"])
    .describe(
      "contact: a real person we should hold as a customer contact. " +
        "automated: a machine, no-reply, or bulk sender. " +
        "vendor: a real person, but at a supplier or platform rather than a customer. " +
        "unknown: not enough signal to say.",
    ),
  person_name: z.string().describe("Their full name from the signature or display name; empty if unknown"),
  job_title: z.string().describe("Job title from the signature; empty if absent"),
  phone: z.string().describe("Direct phone from the signature, digits and formatting as written; empty if absent"),
  company_guess: z
    .string()
    .describe("The company they appear to work for, from the signature or domain; empty if unclear"),
  confidence: z.enum(["high", "low"]).describe("high only when the signature or content makes it plain"),
  reason: z.string().describe("One short sentence, max 20 words, explaining the call"),
});

const SenderBatchSchema = z.object({
  verdicts: z.array(SenderVerdictSchema),
});

export type SenderVerdict = z.infer<typeof SenderVerdictSchema>;

export interface SenderCandidate {
  address: string;
  displayName: string;
  /** What the rules already worked out, passed through as context. */
  ruleReason: string;
  matchedCustomer: string | null;
  /** A recent subject line and the tail of a body, where a signature lives. */
  sampleSubject: string;
  sampleBody: string;
}

const CLASSIFY_SYSTEM = `You are triaging the inbox of a telecom and IT services company (Atlantis Utility) to decide which senders belong in their ERP as customer contacts.

The company resells hosted phone service, internet circuits and network hardware. Their customers are small and mid-sized businesses: restaurants, nurseries, manufacturers, accountants, clinics.

Judge each sender on the evidence given. Specifically:

- A person writing from a customer's own domain about their service, billing or equipment is a "contact".
- A person at a supplier, carrier, platform or recruiter is a "vendor" even though they are a real human.
- Anything sent by a system - receipts, alerts, invoices generated by software, marketing - is "automated", no matter how personal the display name looks.
- Use "unknown" rather than guessing. An unknown lands in a review queue a human reads, which is a perfectly good outcome. A wrong "contact" writes a bad record into shared customer data.

Set confidence "high" only when a signature block, or the content itself, makes the answer plain. A bare display name and a domain is "low".

Extract the person's name, title and direct phone only when they are actually written in the text. Never infer a phone number, never reformat one, and leave a field empty rather than filling it with a guess.

Copy each address back exactly as given, and return exactly one verdict per address.`;

/**
 * Classify a batch of unsettled senders.
 *
 * Batched into one request rather than one per sender: the system prompt is
 * the bulk of the input, so ten senders in one call cost a fraction of ten
 * calls. Returned keyed by address because a model that drops or reorders a
 * row should not silently shift every verdict onto the wrong person.
 */
export async function classifySenders(
  candidates: SenderCandidate[],
): Promise<Map<string, SenderVerdict>> {
  const out = new Map<string, SenderVerdict>();
  if (candidates.length === 0) return out;

  const lines = candidates.map((c, i) => {
    const body = c.sampleBody.slice(-1200).replace(/\s+\n/g, "\n").trim();
    return [
      `## Sender ${i + 1}`,
      `Address: ${c.address}`,
      `Display name: ${c.displayName || "(none)"}`,
      `What our matching rules found: ${c.ruleReason}`,
      c.matchedCustomer ? `Domain belongs to customer: ${c.matchedCustomer}` : null,
      `Recent subject: ${c.sampleSubject || "(none)"}`,
      body ? `End of a recent message (signature is usually here):\n${body}` : "No message text available.",
    ]
      .filter(Boolean)
      .join("\n");
  });

  const response = await client().messages.parse({
    model: CLASSIFY_MODEL,
    max_tokens: 16000,
    system: CLASSIFY_SYSTEM,
    // Classification against a fixed rubric; the thinking that matters is
    // short. Depth here buys nothing and is billed as output.
    output_config: { effort: "low", format: zodOutputFormat(SenderBatchSchema) },
    messages: [
      {
        role: "user",
        content: `Classify these ${candidates.length} senders.\n\n${lines.join("\n\n")}`,
      },
    ],
  });

  record(CLASSIFY_MODEL, response.usage);

  if (response.stop_reason === "refusal") return out;

  for (const v of response.parsed_output?.verdicts ?? []) {
    const addr = v.address.toLowerCase().trim();
    // Only accept verdicts for addresses we actually asked about - a
    // hallucinated address must not become a review item.
    if (candidates.some((c) => c.address === addr)) out.set(addr, v);
  }
  return out;
}

// ── The daily digest and action items ────────────────────────────────────

const ActionItemSchema = z.object({
  title: z.string().describe("Imperative, specific, max 80 chars. e.g. 'Send Salzers the quote for 4 handsets'"),
  detail: z.string().describe("2-3 sentences: what was asked, by whom, when, and what is outstanding"),
  company: z.string().describe("The company it concerns; empty if internal or unclear"),
  state: z
    .enum(["waiting_on_us", "waiting_on_them", "done"])
    .describe(
      "waiting_on_us: they asked and no reply went out. " +
        "waiting_on_them: we answered and are waiting. " +
        "done: the thread reached a conclusion in the window.",
    ),
  priority: z.enum(["high", "medium", "low"]),
  evidence_subject: z.string().describe("The subject line this came from, copied exactly"),
  source_index: z
    .number()
    .describe(
      "The number of the received message this came from, exactly as numbered in the list. " +
        "Required. If it spans several, give the most recent one.",
    ),
});

const DaySummarySchema = z.object({
  summary: z.string().describe("3-6 sentences on what the day's mail amounted to. Plain, specific, no filler."),
  action_items: z.array(ActionItemSchema).describe("Only real, named commitments. Empty array if none."),
});

export type ActionItem = z.infer<typeof ActionItemSchema>;
export type DaySummary = z.infer<typeof DaySummarySchema>;

const DIGEST_SYSTEM = `You read one day of a service company's mailbox and report what actually happened in it.

Atlantis Utility resells hosted phone service, internet circuits and network hardware to small and mid-sized businesses.

You are given the day's inbox subject lines and previews, and the subjects of what was sent from the mailbox the same day. Sent mail is how you tell "they asked and nobody answered" from "handled".

Write a summary that someone can read in fifteen seconds and know where the day stood. Be concrete: name companies and what they wanted. Do not pad it with counts they can already see, and do not describe routine notifications.

Then list action items, and be strict about what qualifies. An action item is a specific thing a named party is waiting on, where the mail shows it is still outstanding. A notification, a newsletter, an FYI, or a thread that already concluded is not an action item. Returning an empty list is correct and common on a quiet day - a list padded with non-items makes the whole thing worthless and will be ignored.

For each item, say which side the ball is on. If a request came in and nothing was sent back in the same window, that is waiting_on_us.

Quote the subject line each item came from exactly, and give its number from the list, so it can be found again.`;

export async function summarizeDay(opts: {
  received: { subject: string; from: string; preview: string; at: string }[];
  sent: { subject: string; to: string; at: string }[];
  /** What the contact sync did, so the summary can mention it in context. */
  outcome: { added: number; review: number; skipped: number };
}): Promise<DaySummary | null> {
  const { received, sent, outcome } = opts;
  if (received.length === 0) return null;

  // Numbered so an action item can point back at the exact message it came
  // from. The number is the only stable handle the model can return - its own
  // wording of a subject drifts between runs, which turned out to mean
  // duplicate cards for one commitment.
  const inbox = received
    .map((m, i) => `${i + 1}. [${m.at}] ${m.from}: ${m.subject}\n   ${m.preview.slice(0, 220)}`)
    .join("\n");
  const outbox = sent.length
    ? sent.map((m) => `- [${m.at}] to ${m.to}: ${m.subject}`).join("\n")
    : "(nothing sent from this mailbox in the window)";

  const response = await client().messages.parse({
    model: DIGEST_MODEL,
    max_tokens: 16000,
    system: DIGEST_SYSTEM,
    output_config: { effort: "medium", format: zodOutputFormat(DaySummarySchema) },
    messages: [
      {
        role: "user",
        content: [
          `Received (${received.length}):`,
          inbox,
          "",
          `Sent (${sent.length}):`,
          outbox,
          "",
          `For context, the contact sync added ${outcome.added} contact(s), ` +
            `queued ${outcome.review} for review and skipped ${outcome.skipped} known or automated senders.`,
        ].join("\n"),
      },
    ],
  });

  record(DIGEST_MODEL, response.usage);

  if (response.stop_reason === "refusal") return null;
  return response.parsed_output ?? null;
}

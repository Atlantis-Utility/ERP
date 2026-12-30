import "server-only";

import { z } from "zod";
import { createClient } from "@supabase/supabase-js";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";

import { client, isAnalysisConfigured, record } from "@/lib/email-intel/analyze";
import { awaitingLnp, patchRequest } from "@/lib/db/port-out";
import { getMessageText, listMessages, type GraphMessage } from "@/lib/microsoft/graph";

/**
 * Reading the carrier's answer.
 *
 * RingLogix replies to whoever asked, with the numbers on the account and the
 * PIN that moves them. The shape of that reply is theirs, not ours, and it
 * has changed before - so this is parsed by a model against a schema rather
 * than by a regex that will be wrong the first time they reformat it.
 *
 * It only ever runs on mail that is actually from them, which is a handful of
 * messages a month, so the cost of using a model here rounds to nothing.
 */

const PARSE_MODEL = "claude-haiku-5-5";

const LNP_DOMAIN = /@ringlogix\.com$/i;

const ParsedSchema = z.object({
  found: z.boolean().describe("True only if this message actually contains a port-out PIN."),
  pin: z.string().describe("The port-out PIN exactly as written. Empty string when found is false."),
  numbers: z
    .array(z.string())
    .describe("Every phone number listed as being on the account, digits only, one per entry."),
  customer: z.string().describe("The customer or account the reply is about, if it names one."),
  note: z.string().describe("Anything a person needs to know - a refusal, a question back, a condition."),
});

const SYSTEM = `You read replies from RingLogix's number-porting desk and pull
out two things: the port-out PIN, and the phone numbers it covers.

Be literal. Copy the PIN exactly as written - do not reformat it, pad it, or
infer one that is not there. If the reply is a question, a refusal, an
acknowledgement, or says the request is in progress, set found to false and
put what they said in "note".

Numbers: digits only, no punctuation, no country code. A number written
805-888-4683 becomes 8058884683.`;

function db() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  });
}

export interface LnpResult {
  mailbox: string;
  replies: number;
  matched: number;
  notes: string[];
}

/**
 * One mailbox's worth of carrier replies.
 *
 * Matching a reply to a request is done on the customer name rather than the
 * thread, because the request goes out as a new message and RingLogix may
 * answer from a different address on the desk than the one we wrote to.
 */
export async function runLnpSweep(mailbox: string, opts: { lookbackHours?: number } = {}): Promise<LnpResult> {
  const box = mailbox.toLowerCase();
  const out: LnpResult = { mailbox: box, replies: 0, matched: 0, notes: [] };

  const sb = db();
  const open = await awaitingLnp(sb);
  // Nothing is waiting on the carrier, so there is nothing a reply could be
  // about. Costs one cheap query and skips the whole Graph read.
  if (open.length === 0) return out;
  if (!isAnalysisConfigured()) {
    out.notes.push("no model configured");
    return out;
  }

  const hours = Math.max(1, Math.min(opts.lookbackHours ?? 24 * 14, 24 * 60));
  const since = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();

  let inbox: GraphMessage[];
  try {
    inbox = await listMessages({ mailbox: box, folder: "inbox", since, top: 100, maxPages: 3 });
  } catch (e) {
    out.notes.push(`inbox read failed: ${(e as Error).message.slice(0, 100)}`);
    return out;
  }

  const fromCarrier = inbox.filter((m) => LNP_DOMAIN.test(m.from?.address ?? ""));
  out.replies = fromCarrier.length;
  if (fromCarrier.length === 0) return out;

  for (const msg of fromCarrier.slice(0, 10)) {
    // Which open request is this about? The customer name in the subject is
    // how our own request was titled, so it survives their reply quoting it.
    const hay = `${msg.subject} ${msg.bodyPreview}`.toLowerCase();
    const target =
      open.find((r) => r.customerName && hay.includes(r.customerName.toLowerCase())) ??
      (open.length === 1 ? open[0] : null);
    if (!target) continue;
    // Already answered on an earlier sweep.
    if (target.lnpMessageId === msg.id) continue;

    let body = "";
    try {
      body = await getMessageText(box, msg.id);
    } catch {
      body = msg.bodyPreview;
    }

    let parsed: z.infer<typeof ParsedSchema> | null = null;
    try {
      const res = await client().messages.parse({
        model: PARSE_MODEL,
        max_tokens: 4000,
        system: SYSTEM,
        output_config: { effort: "low", format: zodOutputFormat(ParsedSchema) },
        messages: [
          {
            role: "user",
            content: `Subject: ${msg.subject}\n\n${body.slice(0, 4000)}`,
          },
        ],
      });
      record(PARSE_MODEL, res.usage);
      if (res.stop_reason !== "refusal") parsed = res.parsed_output ?? null;
    } catch (e) {
      out.notes.push(`parse failed: ${(e as Error).message.slice(0, 90)}`);
      continue;
    }

    if (!parsed) continue;

    if (!parsed.found || !parsed.pin.trim()) {
      // Not the PIN, but still the carrier talking about this request. Keep
      // what they said on the card so the reviewer is not guessing why the
      // wait is long.
      if (parsed.note.trim()) {
        await patchRequest(sb, target.id, { notes: `RingLogix: ${parsed.note.trim()}`.slice(0, 500) });
        out.notes.push(`${target.customerName ?? target.id}: ${parsed.note.slice(0, 80)}`);
      }
      continue;
    }

    const err = await patchRequest(sb, target.id, {
      pin: parsed.pin.trim(),
      dids: parsed.numbers.map((n) => n.replace(/\D/g, "")).filter((n) => n.length >= 10),
      pin_received_at: new Date().toISOString(),
      lnp_message_id: msg.id,
      // Straight to the second gate. The record is not sent by this - a
      // person still has to approve it, because what goes out next is the
      // credential that moves the numbers.
      state: "awaiting_csr_approval",
      notes: parsed.note.trim() ? `RingLogix: ${parsed.note.trim()}`.slice(0, 500) : null,
    });
    if (err) {
      out.notes.push(`store failed: ${err.slice(0, 90)}`);
      continue;
    }
    out.matched += 1;
    out.notes.push(`PIN received for ${target.customerName ?? target.id} (${parsed.numbers.length} numbers)`);
  }

  return out;
}

/**
 * How each person writes, learned from their own sent mail.
 *
 * A drafted reply that lands in somebody's Drafts folder goes out over their
 * name. If it reads like a different person, they have to rewrite it, and a
 * draft that always needs rewriting is worse than no draft. So the agent
 * copies the one thing a model is otherwise bad at: the particular way this
 * person opens, closes, and paces a sentence.
 *
 * Built from sent items only. Received mail is other people's voice, and the
 * quoted history inside a reply is too - which is why `ownWords` cuts at the
 * first quote marker rather than feeding the model a thread that is nine
 * tenths somebody else.
 *
 * Rebuilt weekly rather than nightly. Writing style moves slowly, the sample
 * is 90 days wide, and a nightly rebuild would pay for the same answer seven
 * times.
 */

import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { client, record } from "./analyze";
import { listMessages, getMessageText } from "@/lib/microsoft/graph";
import { createClient } from "@supabase/supabase-js";

const VOICE_MODEL = "claude-haiku-5-5";

/** How many sent messages to read. Enough to see a habit, not a corpus. */
const SAMPLE = 25;

/**
 * Below this many messages, a profile is a guess dressed as a finding.
 * Four sent mails cannot tell a sign-off from a coincidence, so the agent
 * writes in a plain neutral voice instead of a wrong one.
 */
export const MIN_SAMPLE = 6;

/** How long before a profile is rebuilt. */
const STALE_DAYS = 7;

const VoiceSchema = z.object({
  greeting: z
    .string()
    .describe('How they open, with <name> where the recipient goes. e.g. "Hi <name>," — empty if they never greet'),
  signoff: z
    .string()
    .describe('How they close, newlines included. e.g. "Thanks\\nBaljinder" — empty if they never sign off'),
  formality: z.enum(["casual", "neutral", "formal"]),
  sentence_length: z.enum(["short", "medium", "long"]),
  uses_bullets: z.boolean().describe("Whether they break lists onto separate lines rather than running them into a sentence"),
  habits: z
    .array(z.string())
    .describe("Up to five specific, copyable habits. Concrete ('opens by thanking them for the update'), not vague ('professional')"),
  avoid: z
    .array(z.string())
    .describe("Up to three things this person never does, so a draft does not introduce them"),
});

export type Voice = z.infer<typeof VoiceSchema>;

export interface StoredVoice {
  mailbox: string;
  profile: Voice;
  sampled: number;
  builtAt: string;
}

const VOICE_SYSTEM = `You are reading somebody's sent email to describe how they write, so that a
drafted reply can be put in their Drafts folder and sound like them.

Describe only what is actually on the page. If every message you are shown ends
"Thanks\\nBaljinder", say that exactly, with the newline. If the sign-off varies,
give the commonest one. If there is no greeting at all, return an empty string
rather than inventing a polite one.

Habits must be specific enough to copy. "Answers the question in the first
sentence, then explains" is useful. "Clear and professional" is not - every
business writer would match it, so it tells a drafter nothing.

You are describing style, never content. Do not carry over anything about the
customers, prices, or matters discussed.`;

function db() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } },
  );
}

/**
 * Their words, without the thread underneath.
 *
 * Outlook, Gmail and Graph each mark the quoted history differently, and a
 * reply is usually mostly history: feeding the whole body in would teach the
 * model the customer's voice as much as the employee's. Cutting at the first
 * marker loses a little of a long original message and keeps the sample
 * honest.
 */
export function ownWords(body: string): string {
  const cut = body
    .replace(/\r/g, "")
    .split(
      /\n\s*(?:-{3,}\s*Original Message|From:\s|On .{0,80}\bwrote:|_{10,}|Sent from my )/i,
    )[0];
  return cut.trim().slice(0, 1200);
}

/** Read a stored profile. Null if there is none, or it is too thin to use. */
export async function getVoice(mailbox: string): Promise<StoredVoice | null> {
  const { data, error } = await db()
    .from("email_voice_profiles")
    .select("*")
    .eq("mailbox", mailbox.toLowerCase())
    .maybeSingle();
  if (error || !data) return null;
  if ((data.sampled ?? 0) < MIN_SAMPLE) return null;
  return {
    mailbox: data.mailbox,
    profile: data.profile as Voice,
    sampled: data.sampled,
    builtAt: data.built_at,
  };
}

function isStale(builtAt: string): boolean {
  const age = Date.now() - new Date(builtAt).getTime();
  return age > STALE_DAYS * 24 * 60 * 60 * 1000;
}

/**
 * Build or refresh one person's profile.
 *
 * Returns what is stored, including a profile too thin to use - the caller
 * reports `sampled` so "we could not learn your voice" is visible rather
 * than silently producing neutral drafts forever.
 */
export async function buildVoice(
  mailbox: string,
  opts: { force?: boolean } = {},
): Promise<{ stored: StoredVoice | null; sampled: number; rebuilt: boolean; note?: string }> {
  const box = mailbox.toLowerCase();

  if (!opts.force) {
    const { data } = await db()
      .from("email_voice_profiles")
      .select("*")
      .eq("mailbox", box)
      .maybeSingle();
    if (data && !isStale(data.built_at)) {
      return {
        stored:
          (data.sampled ?? 0) >= MIN_SAMPLE
            ? { mailbox: data.mailbox, profile: data.profile as Voice, sampled: data.sampled, builtAt: data.built_at }
            : null,
        sampled: data.sampled ?? 0,
        rebuilt: false,
      };
    }
  }

  const since = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();
  const sent = await listMessages({ mailbox: box, folder: "sentitems", since, top: 100, maxPages: 2 });

  // Prefer replies to real people over one-line forwards: a forward with no
  // added text teaches nothing about how somebody writes.
  const samples: string[] = [];
  for (const m of sent) {
    if (samples.length >= SAMPLE) break;
    const text = ownWords(await getMessageText(box, m.id));
    if (text.length < 60) continue;
    samples.push(`Subject: ${m.subject}\n${text}`);
  }

  if (samples.length < MIN_SAMPLE) {
    await db()
      .from("email_voice_profiles")
      .upsert(
        { mailbox: box, profile: {}, sampled: samples.length, built_at: new Date().toISOString() },
        { onConflict: "mailbox" },
      );
    return {
      stored: null,
      sampled: samples.length,
      rebuilt: true,
      note: `only ${samples.length} usable sent messages, need ${MIN_SAMPLE}`,
    };
  }

  const response = await client().messages.parse({
    model: VOICE_MODEL,
    max_tokens: 4000,
    system: VOICE_SYSTEM,
    // Reading a sample and describing what is on the page. The judgement is
    // shallow; depth here is billed as output and buys nothing.
    output_config: { effort: "low", format: zodOutputFormat(VoiceSchema) },
    messages: [
      {
        role: "user",
        content: `Here are ${samples.length} messages sent by ${box}.\n\n${samples.join("\n\n---\n\n")}`,
      },
    ],
  });
  record(VOICE_MODEL, response.usage);

  if (response.stop_reason === "refusal" || !response.parsed_output) {
    return { stored: null, sampled: samples.length, rebuilt: false, note: "model declined" };
  }

  const profile = response.parsed_output;
  const builtAt = new Date().toISOString();
  const { error } = await db()
    .from("email_voice_profiles")
    .upsert({ mailbox: box, profile, sampled: samples.length, built_at: builtAt }, { onConflict: "mailbox" });
  if (error) {
    return { stored: null, sampled: samples.length, rebuilt: false, note: `store failed: ${error.message}` };
  }

  return { stored: { mailbox: box, profile, sampled: samples.length, builtAt }, sampled: samples.length, rebuilt: true };
}

/**
 * The profile as instructions a drafter can follow.
 *
 * Deliberately prescriptive about the greeting and sign-off, because those
 * are the two things a reader notices immediately and the two a model will
 * otherwise replace with its own house style.
 */
export function voiceBrief(v: StoredVoice | null): string {
  if (!v) {
    return [
      "No voice profile for this mailbox yet, so write plainly:",
      "- Open with the person's first name, close with a short thanks.",
      "- Answer in the first sentence. No preamble, no marketing tone.",
    ].join("\n");
  }
  const p = v.profile;
  return [
    `Write exactly as ${v.mailbox} writes, learned from ${v.sampled} of their sent messages:`,
    p.greeting ? `- Open with: ${JSON.stringify(p.greeting)} (substitute their first name)` : "- They do not use a greeting; start with the answer.",
    p.signoff ? `- Close with: ${JSON.stringify(p.signoff)}` : "- They do not sign off; end on the last sentence.",
    `- Register: ${p.formality}. Sentences: ${p.sentence_length}.`,
    p.uses_bullets ? "- They break lists onto separate lines." : "- They keep lists inside sentences; do not use bullets.",
    ...p.habits.map((h) => `- ${h}`),
    ...p.avoid.map((a) => `- Never: ${a}`),
  ].join("\n");
}

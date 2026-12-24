/**
 * Businesses publicly asking for a phone system.
 *
 * This is the rarest and best lead we can buy: not a business that fits our
 * customer shape, but one that has written down, in public, that it is
 * shopping. The exemplar is a South African BPO posting "we are currently
 * looking for an all-in-one, cloud-based dialler and VoIP solution ... please
 * email us with your pricing structure".
 *
 * Three things were measured on 2026-12-23 before any of this was written,
 * because every one of them changes what the code should do:
 *
 *   Price.  $0.0401 for 30 posts, so $0.00134 a post - a third of what a
 *     Google Maps business costs. Money is not the constraint here.
 *
 *   Yield.  82 posts across six queries returned one genuine buyer. Treat
 *     one-in-thirty as the planning number, not a pessimistic floor.
 *
 *   What the noise is.  Not random: it is *our competitors*. The phrase
 *     "business phone system" on LinkedIn belongs to MSPs, VoIP resellers
 *     and telecom consultants writing thought-leadership, and they use a
 *     buyer's vocabulary while selling. Of 32 posts under relevance sorting,
 *     every single one was a vendor. That is why the classifier below is
 *     written around one distinction and not around topic matching.
 *
 * Sorting is `date`, deliberately. Relevance sorting is worse here, which is
 * the opposite of what it was for Google reviews: LinkedIn relevance rewards
 * engagement and keyword density, and that is exactly what a vendor's
 * marketing post optimises for. A buyer asking a question once gets no
 * engagement. Date sorting at least cannot prefer the seller.
 *
 * One retrieval limit, found by trying it: searching the exemplar post's own
 * headline did not return the exemplar post. LinkedIn's search index is not
 * exhaustive, so this sweep finds *some* of what is out there, never all of
 * it. It is a net, not a query.
 */

import { randomUUID } from "crypto";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { client, record, isAnalysisConfigured } from "@/lib/email-intel/analyze";
import { runActor } from "@/lib/apify";

const ACTOR = "harvestapi/linkedin-post-search";

/**
 * Classification only, so Haiku. The judgement is "is this person buying or
 * selling", which is a rubric a small model applies as well as a large one -
 * and at a batch of thirty posts it costs about a tenth of a cent, against
 * the four cents the posts themselves cost. The model is not the expense.
 */
const MODEL = "claude-haiku-5-5";

/** Measured, not quoted: $0.0401 / 30 posts on 2026-12-23. */
export const COST_PER_POST = 0.00134;

/**
 * The phrases a buyer writes.
 *
 * Every one of these is in the first person and asks for something. That is
 * on purpose: a vendor writes "is your phone system holding you back", a
 * buyer writes "we are looking for". The queries that failed hardest in
 * testing were the neutral ones ("business phone system", "VoIP provider"),
 * which return the seller's half of the conversation.
 *
 * Rotated a few at a time by the caller's cursor, so a week covers the list
 * rather than one day re-asking the same question and re-reading the same
 * posts.
 */
const QUERIES = [
  "we are looking for a VoIP provider",
  "we are currently looking for a cloud phone system",
  "looking for a technology partner dialler VoIP",
  "can anyone recommend a business phone system",
  "seeking proposals for a new phone system",
  "we need a new phone system for our offices",
  "looking for recommendations on a cloud phone provider",
  "if your company provides telephony solutions we would like to hear from you",
  "requesting quotes for VoIP phone service",
  "our business is switching phone providers recommendations",
  "looking for a call centre dialler solution",
  "we are evaluating phone system vendors",
];

/**
 * How many queries one run asks.
 *
 * Six, not three, because supply turned out to be the binding constraint
 * rather than money: on 2026-12-23 three phrases over a one-week window
 * returned 11 posts against an allowance of 30. Asking more phrases costs
 * nothing extra - the budget still caps the total posts - and a week of
 * these posts is thin enough that breadth beats depth.
 */
export const QUERIES_PER_RUN = 6;

export function queriesAt(cursor: number): { queries: string[]; next: number } {
  const queries: string[] = [];
  let at = ((cursor % QUERIES.length) + QUERIES.length) % QUERIES.length;
  for (let i = 0; i < QUERIES_PER_RUN; i++) {
    queries.push(QUERIES[at]);
    at = (at + 1) % QUERIES.length;
  }
  return { queries, next: at };
}

/** One post as the actor returns it, narrowed to what we use. */
interface RawPost {
  id?: string;
  linkedinUrl?: string;
  content?: string;
  author?: {
    name?: string;
    info?: string;
    linkedinUrl?: string;
    type?: string;
  };
  postedAt?: { date?: string };
  engagement?: { likes?: number; comments?: number };
}

export interface IntentPost {
  id: string;
  url: string;
  text: string;
  authorName: string;
  authorHeadline: string;
  authorUrl: string;
  postedAt: string;
}

/**
 * A post the model says is a real buyer, with what it pulled out of it.
 *
 * `region` is captured but never filtered on. The exemplar was South Africa
 * selling into the UK, which Atlantis cannot serve; whether that matters is
 * a judgement for whoever works the lead, so the lead says where they are
 * and lets a person decide rather than discarding it here.
 */
export interface IntentLead extends IntentPost {
  company: string;
  wants: string;
  contact: string | null;
  region: string | null;
  quote: string;
}

/* ── finding ───────────────────────────────────────────────────────────── */

export async function findIntentPosts(opts: {
  queries: string[];
  maxPosts: number;
}): Promise<IntentPost[]> {
  if (opts.queries.length === 0 || opts.maxPosts <= 0) return [];

  // Per query, not in total - the actor's maxPosts is per search. Rounded up
  // so a small budget still asks every query rather than silently dropping
  // the last one to zero.
  const perQuery = Math.max(1, Math.ceil(opts.maxPosts / opts.queries.length));

  const raw = await runActor<RawPost>(
    ACTOR,
    {
      searchQueries: opts.queries,
      maxPosts: perQuery,
      // A month-old "we are looking for a provider" has already been
      // answered by somebody else. A week is the window where a reply is
      // still worth sending.
      postedLimit: "week",
      sortBy: "date",
      // Everything below is an upsell the sweep does not need. Each one is
      // separately billed, and profile/reaction/comment scraping is where
      // this actor gets expensive.
      profileScraperMode: "short",
      scrapeReactions: false,
      scrapeComments: false,
    },
    { maxItems: opts.maxPosts, timeoutSecs: 240 },
  );

  const seen = new Set<string>();
  const out: IntentPost[] = [];

  for (const p of raw) {
    const text = String(p.content ?? "").trim();
    const url = String(p.linkedinUrl ?? "").trim();
    const id = String(p.id ?? url);
    // A post with no text cannot be classified, and the same post comes back
    // under more than one query.
    if (!id || !text || seen.has(id)) continue;
    seen.add(id);

    out.push({
      id,
      url,
      text,
      authorName: String(p.author?.name ?? "").trim(),
      authorHeadline: String(p.author?.info ?? "").trim(),
      authorUrl: String(p.author?.linkedinUrl ?? "").trim(),
      postedAt: String(p.postedAt?.date ?? ""),
    });
  }

  return out;
}

/**
 * Compare a quote to the post it claims to come from.
 *
 * Punctuation only, never words. LinkedIn posts are full of typographic
 * apostrophes and dashes that a model routinely returns as their ASCII
 * equivalents, and a strict match throws the quote away for it - which is
 * how the first live run wrote a lead with no quote on 2026-12-23, losing
 * the one field that lets somebody open a call with the customer's own
 * words. Normalising the punctuation keeps the check honest about content
 * while forgiving the thing that is not a difference in content.
 */
function forMatch(s: string): string {
  return s
    .replace(/[\u2018\u2019\u201b\u2032]/g, "'")
    .replace(/[\u201c\u201d\u201f\u2033]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/* ── judging ───────────────────────────────────────────────────────────── */

const VerdictSchema = z.object({
  verdicts: z.array(
    z.object({
      id: z.string().describe("The post id exactly as given."),
      verdict: z
        .enum(["buyer", "seller", "other"])
        .describe(
          "buyer: the author's own organisation is asking to buy or is " +
            "inviting providers to approach them. seller: the author is " +
            "offering, promoting or advising about these services, however " +
            "the post is phrased. other: anything else, including hiring.",
        ),
      company: z
        .string()
        .describe("The organisation that would be buying. Empty if unclear."),
      wants: z
        .string()
        .describe("One sentence: what they are asking for. Empty unless buyer."),
      contact: z
        .string()
        .describe(
          "An email address or phone number published in the post itself. " +
            "Empty if the post does not give one. Never guess.",
        ),
      region: z
        .string()
        .describe("Country or city if the post states one. Empty otherwise."),
      quote: z
        .string()
        .describe(
          "The sentence from the post where they ask, copied word for word " +
            "from the text given. Empty unless buyer.",
        ),
    }),
  ),
});

const SYSTEM = `You sort LinkedIn posts for a telecoms company that sells business phone systems, VoIP, call queues and internet failover.

You are looking for one thing: a post where the author's own organisation is SHOPPING. Everything else is noise.

The hard part, and the only part that matters:

Most posts about phone systems are written by people SELLING phone systems - managed service providers, VoIP resellers, telecom consultants, voice-AI startups. They write in the buyer's vocabulary on purpose. "Is your phone system costing you customers?", "Most businesses don't realise their phone system is leaking revenue", "Here's what to look for when choosing a provider", a case study about a client they migrated, a post about an outage they fixed. Every one of those is a SELLER, no matter how much it sounds like a problem statement. If the author would be the supplier in the deal they describe, the verdict is "seller".

Mark "buyer" only when the author's own organisation is asking. The signals are first person and a request: "we are looking for", "we are currently evaluating", "can anyone recommend", "please send us your pricing", "if your company provides X we would like to hear from you", "we are requesting proposals". An invitation for providers to get in touch is a buyer even when it reads like an announcement.

Also "seller": wholesale telecom traffic, SIP termination, DID supply and lead-reselling posts between carriers. Those are industry trading, not a business buying a phone system.

Mark "other" for: hiring and recruitment posts, product launches, industry news, market reports, conference posts, and anything not about business communications at all.

Two rules you must not break. Copy the quote word for word from the post text you are given - never tidy it, never write one. Give a contact only if the post itself prints an email address or phone number; if it does not, leave it empty.

When you are unsure between buyer and seller, answer "seller". A missed buyer costs nothing; a vendor's advert on the call queue wastes a person's morning and makes the whole queue less trusted.`;

export async function classifyIntent(posts: IntentPost[]): Promise<IntentLead[]> {
  if (posts.length === 0) return [];
  if (!isAnalysisConfigured()) return [];

  const blocks = posts.map((p, i) =>
    [
      `## Post ${i + 1}`,
      `id: ${p.id}`,
      `Author: ${p.authorName || "(unknown)"}`,
      `Author headline: ${p.authorHeadline || "(none)"}`,
      `Posted: ${p.postedAt.slice(0, 10)}`,
      // Long enough to carry a requirements list, short enough that thirty
      // posts stay a cheap single call.
      `Text:\n${p.text.slice(0, 1800)}`,
    ].join("\n"),
  );

  const response = await client().messages.parse({
    model: MODEL,
    max_tokens: 16000,
    system: SYSTEM,
    output_config: { effort: "low", format: zodOutputFormat(VerdictSchema) },
    messages: [
      {
        role: "user",
        content: `Classify these ${posts.length} posts.\n\n${blocks.join("\n\n")}`,
      },
    ],
  });

  record(MODEL, response.usage);
  if (response.stop_reason === "refusal") return [];

  const byId = new Map(posts.map((p) => [p.id, p]));
  const out: IntentLead[] = [];

  for (const v of response.parsed_output?.verdicts ?? []) {
    if (v.verdict !== "buyer") continue;
    const post = byId.get(v.id);
    // Only accept a verdict for a post we actually sent - a hallucinated id
    // must not become a lead.
    if (!post) continue;

    // The quote has to be in the post. A model that paraphrases here would
    // put words in a stranger's mouth on a card somebody then reads out on
    // a cold call.
    const quote = v.quote.trim();
    const grounded =
      quote.length > 0 && forMatch(post.text).includes(forMatch(quote).slice(0, 60));

    out.push({
      ...post,
      company: v.company.trim() || post.authorName || "Unknown company",
      wants: v.wants.trim(),
      contact: v.contact.trim() || null,
      region: v.region.trim() || null,
      quote: grounded ? quote : "",
    });
  }

  return out;
}

/* ── the lead it becomes ───────────────────────────────────────────────── */

export function describeIntent(lead: IntentLead): string {
  const lines: string[] = [];
  if (lead.quote) lines.push(`They asked, on LinkedIn: "${lead.quote}"`);
  if (lead.wants) lines.push(`What they want: ${lead.wants}`);
  if (lead.region) lines.push(`Where they are: ${lead.region}`);
  if (lead.contact) lines.push(`Contact they published: ${lead.contact}`);
  if (lead.authorHeadline) lines.push(`Posted by ${lead.authorName} - ${lead.authorHeadline}`);
  lines.push(`Posted ${lead.postedAt.slice(0, 10)}. ${lead.url}`);
  return lines.join("\n");
}

export function newIntentLeadId(): string {
  return randomUUID();
}

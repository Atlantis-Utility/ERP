import { createServiceRoleClient } from "@/lib/supabase/server";
import { client, isAnalysisConfigured, record } from "@/lib/email-intel/analyze";
import { MarketingError } from "./errors";
import { PAIN_POINTS } from "./facts";

/**
 * What is actually working out there, read weekly.
 *
 * Until now the drafter had no outside input at all: it wrote from
 * facts.ts and a list of the last thirty headlines, the latter only so it
 * would not repeat itself. Good posts, written in a room with no windows.
 *
 * This opens one. The model searches the live web for short-form and B2B
 * social posts that are performing, reads what they have in common, and
 * writes a brief on the craft of them - how they open, how they are paced,
 * what makes somebody watch past the second second.
 *
 * Two deliberate limits, and they are the whole design.
 *
 * It studies FORM, never CLAIMS. The brief may talk about hooks, structure,
 * pacing, length and calls to action. It may not carry a statistic, a price,
 * a competitor's name or an assertion about Atlantis, because every claim we
 * make still has to come from facts.ts. Research that could smuggle a number
 * into a post would be a hole in the one rule this whole feature rests on.
 *
 * And it is weekly, not daily. What makes a hook work does not turn over in
 * a day, and the drafter runs every morning.
 */

const MODEL = "claude-sonnet-5-5";

/** Anthropic's hosted search, which needs no key or account of our own. */
const SEARCH_TOOL = "web_search_20260318";

/**
 * How many searches one pass may make.
 *
 * Twelve, not eight: at eight the first real run ended with "my search quota
 * ran out before I could dig further" written into the brief itself, and the
 * sections it had not reached were the thin ones. Four more searches cost
 * four cents.
 */
const MAX_SEARCHES = 12;

const KEY = "marketing:research";

/** A brief older than this is rewritten on the next daily run. */
const STALE_DAYS = 7;

export interface ResearchBrief {
  /** The brief itself, as the drafter is given it. */
  text: string;
  /** Where it looked, so a person can check the thinking. */
  sources: { title: string; url: string }[];
  /** When it was written. */
  at: string;
  /** What it cost, so the page can show it. */
  costUsd: number;
}

const db = () => createServiceRoleClient();

export async function readBrief(): Promise<ResearchBrief | null> {
  const { data, error } = await db().from("settings").select("value").eq("key", KEY).maybeSingle();
  if (error) return null;
  const v = data?.value as ResearchBrief | null;
  return v?.text ? v : null;
}

export function isStale(brief: ResearchBrief | null): boolean {
  if (!brief) return true;
  const age = Date.now() - Date.parse(brief.at);
  return !Number.isFinite(age) || age > STALE_DAYS * 24 * 60 * 60 * 1000;
}

const SYSTEM = `You study how short-form social content is made, and you write
a short brief for one writer: the person drafting next week's posts for a
telecoms and network company that sells to small businesses - restaurants,
trades, clinics, shops - in Ventura County, California.

Search the live web before you write anything. Look for what is actually
being watched and shared right now on LinkedIn, TikTok, Instagram Reels,
YouTube Shorts and Facebook: the openings that stop a scroll, how long the
good ones are, how they are cut, how they end. Prefer analyses with real
numbers in them - view counts, watch-through, engagement - over opinion
pieces. Prefer this quarter over last year.

Write about CRAFT, and only craft. That means:

  yes   how a video opens in its first second or two, and why it holds
  yes   the shape of a post: how long, how many beats, where the turn is
  yes   pacing, cuts, captions, text on screen, sound-off viewing
  yes   how the good ones ask for something at the end
  yes   what is tired right now and reads as dated

  no    any statistic, percentage, price or number about a product
  no    any competitor's name, or a claim about any company
  no    anything about Atlantis - you know nothing about it and must not guess
  no    topic suggestions that need a fact we may not have

That list is not a style preference. Everything this company says about
itself comes from a separate approved list of facts, and a brief that
carried a claim would route around it.

Write 250 to 400 words, in plain prose, addressed to the writer. Be specific
and concrete: "open on an object in the room, not on a statement" beats "use
strong hooks". Where something you found contradicts something else, say so
rather than averaging them. If the search turns up little of substance, say
that plainly and keep the brief short - an honest short brief is worth more
than a padded one.

Do not include a preamble, a title, or a closing summary. Just the brief.`;

/**
 * Research once, and store it.
 *
 * Returns the brief it wrote. Throws rather than returning a stale one, so a
 * failed pass is visible on the page instead of quietly serving last week's.
 */
export async function refreshBrief(): Promise<ResearchBrief> {
  if (!isAnalysisConfigured()) {
    throw new MarketingError("ANTHROPIC_API_KEY isn't set, so nothing can be researched");
  }

  const response = await client().messages.create({
    model: MODEL,
    max_tokens: 8000,
    system: SYSTEM,
    // Sonnet defaults to high effort. Twelve searches and a page of notes
    // is reading, not reasoning, and medium reads the same for a third less.
    output_config: { effort: "medium" },
    tools: [{ type: SEARCH_TOOL, name: "web_search", max_uses: MAX_SEARCHES } as never],
    messages: [
      {
        role: "user",
        content: [
          "Research what is working in short-form social content right now, and write the brief.",
          "",
          "The posts it will shape are about these problems, so weight your searching towards",
          "service businesses and the people who run them rather than consumer brands:",
          `- ${PAIN_POINTS}`,
        ].join("\n"),
      },
    ],
  });
  record(MODEL, response.usage);

  if (response.stop_reason === "refusal") {
    throw new MarketingError("The model declined to write the research brief");
  }

  // The reply is text blocks interleaved with the search results it used.
  // Only the prose is the brief; the rest is working.
  const text = response.content
    .flatMap((b) => (b.type === "text" ? [(b as { text: string }).text] : []))
    .join("")
    .trim();

  if (text.length < 120) throw new MarketingError("The research came back empty. Try again.");

  // Where it looked, so a person can check the brief the same way they would
  // check a claim about a customer.
  //
  // These come off the web_search_tool_result blocks, not off citations on
  // the text: the hosted search returns its results as their own blocks and
  // the prose it then writes carries no citations at all. Reading the text
  // blocks returned an empty source list on the first real run, which made a
  // brief that cites "tool-vendor blogs" impossible to check.
  const sources = new Map<string, string>();
  for (const block of response.content) {
    if (block.type !== "web_search_tool_result") continue;
    const results = (block as unknown as { content?: unknown }).content;
    for (const r of (Array.isArray(results) ? results : []) as Record<string, unknown>[]) {
      const url = String(r.url ?? "");
      if (url.startsWith("http")) sources.set(url, String(r.title ?? url));
    }
  }

  const usage = response.usage as unknown as { server_tool_use?: { web_search_requests?: number } };
  const searches = usage.server_tool_use?.web_search_requests ?? 0;

  const brief: ResearchBrief = {
    text,
    sources: [...sources.entries()].map(([url, title]) => ({ url, title })).slice(0, 12),
    at: new Date().toISOString(),
    // Anthropic bills hosted search per request, on top of the tokens.
    costUsd: Number((searches * 0.01).toFixed(4)),
  };

  const { error } = await db().from("settings").upsert({ key: KEY, value: brief });
  if (error) throw new MarketingError(`Researched, but could not store it: ${error.message}`);

  return brief;
}

/**
 * The brief as the drafting prompt receives it.
 *
 * Empty string when there is none, so drafting works exactly as it did
 * before research existed rather than failing because a pass did not run.
 */
export function briefForPrompt(brief: ResearchBrief | null): string {
  if (!brief?.text) return "";
  return [
    "",
    "What is working in short-form social right now, researched " +
      new Date(brief.at).toLocaleDateString("en-GB", { day: "numeric", month: "long" }) +
      ". This shapes HOW you write - the opening, the shape, the pacing, the",
    "last line. It does not change WHAT you may claim: every fact about",
    "Atlantis still comes from the list above, and nothing in this brief is a",
    "fact about us even if it reads like one.",
    "",
    brief.text,
  ].join("\n");
}

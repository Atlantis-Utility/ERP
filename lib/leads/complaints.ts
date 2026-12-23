import { runActor } from "@/lib/apify";

/**
 * Businesses whose own customers say they cannot be reached.
 *
 * This is the closest thing to real intent that money can buy at this scale,
 * and it took two failures to find. A Reddit sweep for people shopping for a
 * phone system returned pixel art for "8x8 alternative". Scraping a
 * business's newest Google reviews returned nothing either - but that was the
 * sort's fault, not the data's: newest reviews are the five-stars a business
 * solicits. Sorted by LOWEST rating, the complaints are there.
 *
 * Measured on five Oxnard plumbers, 54 reviews, December 2026: one in five
 * had a customer saying the phone goes unanswered. That is not a lead asking
 * us to call - nobody advertises that they are shopping - but it is a
 * documented, quotable, operational problem that an auto attendant, a queue
 * or an AI receptionist fixes. A caller can open with it.
 *
 * What is deliberately NOT inferred: anything about who their provider is,
 * what they pay, or whether they are in contract. None of that is in a
 * review, and a pitch built on a guess about it falls apart on the call.
 */

/**
 * A customer saying this business could not be reached by phone.
 *
 * Written to match the complaint, not the topic: "the receptionist answered
 * all my questions" must not match, and did in the first draft. Every clause
 * needs an explicit negative or a hold/voicemail phrase.
 */
const PHONE_PAIN =
  /(no ?-? ?one|nobody|never|couldn'?t|could not|can'?t|cannot|unable to|impossible to|didn'?t|did not|won'?t|wouldn'?t)[^.!?]{0,45}(answer|pick ?up|get through|get a ?hold|reach|call(ed)? back|return(ed)? (my |our |the )?(call|phone|message))|straight to voicemail|goes? (straight )?to voicemail|left (\d+|several|multiple|many|two|three|four|five) (messages?|voicemails?)|(on|placed on) hold for (\d+|over|more than|an hour|hours)|busy signal|phone (number )?(is |was )?(disconnected|not in service|out of service)/i;

/**
 * How old a complaint may be and still mean anything.
 *
 * Measured on the first backfill: of nine businesses flagged, four were
 * carrying a gripe from 2017 or 2021. A caller opening with "a customer in
 * 2017 said nobody answered" is opening with nothing - the receptionist has
 * changed twice since. Three years is the line.
 */
const MAX_AGE_MS = 3 * 365 * 24 * 60 * 60 * 1000;

export interface Complaint {
  placeId: string;
  /** The sentence it was found in, verbatim, so a person can judge it. */
  quote: string;
  stars: number;
  /** ISO date, so an old gripe can be told from a current one. */
  when: string;
}

interface ReviewedPlace {
  placeId?: string;
  reviews?: { text?: string; stars?: number; publishedAtDate?: string }[];
}

/** The sentence around the match, trimmed to something a caller can read aloud. */
function sentenceAround(text: string, at: number): string {
  const flat = text.replace(/<br\s*\/?>/gi, " ").replace(/\s+/g, " ").trim();
  const idx = Math.min(at, flat.length - 1);
  let start = flat.lastIndexOf(".", idx);
  start = start === -1 ? 0 : start + 1;
  let end = flat.indexOf(".", idx);
  end = end === -1 ? flat.length : end + 1;
  const out = flat.slice(start, end).trim();
  return out.length > 240 ? `${out.slice(0, 237)}...` : out;
}

/**
 * Pull the lowest-rated reviews for these places and keep the phone
 * complaints.
 *
 * Called with keepers only. Paying to read the reviews of a business we are
 * about to discard as a duplicate is the one way this gets expensive for
 * nothing - roughly three in ten of what the sweep scrapes is already on the
 * board.
 */
export async function findPhoneComplaints(
  placeIds: string[],
  opts: { reviewsPerPlace?: number } = {},
): Promise<Map<string, Complaint>> {
  const out = new Map<string, Complaint>();
  if (placeIds.length === 0) return out;

  const perPlace = opts.reviewsPerPlace ?? 10;

  const places = await runActor<ReviewedPlace>(
    "compass/crawler-google-places",
    {
      placeIds,
      language: "en",
      scrapeContacts: false,
      maxReviews: perPlace,
      // The whole point. "newest" is where the solicited five-stars are;
      // "lowestRanking" is where somebody writes that they rang four times.
      reviewsSort: "lowestRanking",
    },
    { maxItems: placeIds.length, timeoutSecs: 280 },
  );

  for (const p of places) {
    if (!p.placeId) continue;
    for (const r of p.reviews ?? []) {
      if (!r.text) continue;
      const m = PHONE_PAIN.exec(r.text);
      if (!m) continue;
      const when = Date.parse(String(r.publishedAtDate ?? ""));
      if (!Number.isNaN(when) && Date.now() - when > MAX_AGE_MS) continue;

      const found: Complaint = {
        placeId: p.placeId,
        quote: sentenceAround(r.text, m.index),
        stars: r.stars ?? 0,
        when: String(r.publishedAtDate ?? "").slice(0, 10),
      };
      // Keep the most recent one per place: an old gripe is weaker, and a
      // caller only needs one to open with.
      const held = out.get(p.placeId);
      if (!held || found.when > held.when) out.set(p.placeId, found);
    }
  }

  return out;
}

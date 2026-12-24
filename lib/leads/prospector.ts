/**
 * The daily lead sweep.
 *
 * Two different things are being looked for, and they are not the same
 * quantity of thing:
 *
 *   fit     - a business shaped like the ones we already serve. There are
 *             thousands of these and we can find as many a day as we care to
 *             pay for.
 *   intent  - a business that has actually said its phones are a problem.
 *             There are a handful of these a week in the whole county, and no
 *             budget buys more of them than exist.
 *
 * So fit supplies the daily volume and intent rides on top as a flag. A lead
 * carrying both goes to the top of the board; a lead carrying only fit is
 * still worth a call, and is marked as the colder thing it is.
 *
 * This sweep is Atlantis's own. It calls nothing at RingLogix - no API, no
 * portal, no live dependency on them at all. It does read two tables in our
 * own Supabase to avoid prospecting people we already serve, and one of them
 * is called `ringlogix_customers` only because that is where its rows came
 * from originally: it is our table, filled by our nightly sync, and it is the
 * only place in the database that holds a customer's company name and phone
 * number. `customer_profiles` holds the Atlantis side - website, ISP,
 * address - but no name and no number, so it cannot match a business on its
 * own. Both are used, and neither reaches outside the ERP.
 *
 * Everything here is sized by what is left of the month's Apify credit,
 * divided by the days left in the cycle. That self-levels: a day we skip
 * leaves more for tomorrow, and a day that overshoots leaves less, without
 * anybody tuning a constant.
 */

import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "crypto";
import {
  COST_PER_POST,
  QUERIES_PER_RUN as INTENT_QUERIES_PER_RUN,
  classifyIntent,
  describeIntent,
  findIntentPosts,
  queriesAt as intentQueriesAt,
} from "@/lib/leads/linkedin-intent";
import { budget, BudgetSpent, isApifyConfigured, runActor } from "@/lib/apify";
import { findPhoneComplaints } from "./complaints";
import type { Lead, LeadPriority } from "@/lib/db/leads";
import { TERRITORY, VERTICALS } from "./territory";

/* ────────────────────────────── cost model ────────────────────────────── */

/**
 * Apify's own per-event prices, read from the API on 23 Dec 2026.
 *
 * These drive how many places we dare ask for, so a stale number here is
 * overspend rather than a wrong display. `reviews` is the worst case - three
 * matching reviews at $0.0005 - and most places have none, so a run usually
 * costs less than planned. Planning for the worst is the point: the budget
 * can be underspent safely and overspent only once.
 */
const COST = {
  place: 0.004,
  /**
   * Ten lowest-rated reviews for one place, planned high on purpose.
   *
   * Two measured runs disagreed - one implied $0.0014 for ten reviews, the
   * other $0.007 - because the platform's compute share swamps a run this
   * small. Planning at the worse of the two means a day can come in under
   * budget but never over it.
   */
  scan: 0.004,
  /**
   * One LinkedIn post, measured at $0.0401 for 30 on 2026-12-23.
   *
   * Taken from the module that spends it rather than written twice - a
   * price that drifts apart from the code charging it is how a budget
   * silently stops being a budget.
   */
  intentPost: COST_PER_POST,
};

/**
 * The share of a day's money spent asking whether a business's own customers
 * say it cannot be reached by phone, rather than on finding more businesses.
 *
 * This is the trade the sweep now makes: fewer leads, each with a reason to
 * ring that is quotable rather than inferred. At 0.4 a day finds roughly a
 * fifth fewer businesses and checks most of the ones it keeps.
 */
const SCAN_SHARE = 0.4;

/**
 * The share of a day's money spent on businesses publicly asking to buy.
 *
 * This lane is different in kind from the other two. Those find a business
 * that looks like our customers and infer a reason to ring; this one finds a
 * business that has written down that it is shopping. When it lands, it is
 * the best lead of the day by a distance.
 *
 * It is a quarter rather than a half because the yield is measured and low:
 * one buyer per thirty posts, and the thirty are mostly our own competitors
 * advertising. At a full $5 month a quarter buys about thirty posts a day,
 * so roughly one real buyer a day. On a depleted month it buys a handful of
 * posts and finds nothing for days at a time - that is the budget talking,
 * not a fault, and raising this number is the only lever.
 */
const INTENT_SHARE = 0.25;

/**
 * Below this, scanning is money spent on an empty page.
 *
 * Set from the backfill of 23 Dec 2026: 34 sweep leads with 40+ reviews were
 * scanned and 9 carried a phone complaint, 4 of them recent enough to use.
 * Every one of those came from a listing with hundreds of reviews - a
 * business with 20 has not been complained about yet, whatever its phones
 * are like.
 */
const MIN_REVIEWS_TO_SCAN = 40;
/**
 * What one business costs us.
 *
 * Contact enrichment is deliberately off. It crawls the business's own site
 * for an email address and found one on about four in ten - but it also
 * drags in a `place-details-scraped` charge that does not appear in the
 * input and cannot be turned off while it is on, taking a lead from $0.004
 * to nearly $0.008. On a $5 month that is the difference between roughly
 * thirteen leads a day and twenty-five, so the budget buys reach instead.
 *
 * Nothing else is lost by it: the base scrape still carries the name, phone,
 * address, category, rating, review count and the website. Only the email
 * address and the social profiles go.
 */
const PER_PLACE = COST.place;

/** Never ask for more than this in one day however much credit is lying about. */
const MAX_PLACES_PER_DAY = 45;

/**
 * How many (vertical x city) queries one day's places are spread over.
 *
 * Five rather than three because the rotation moves city-fastest: a wider run
 * reaches five towns instead of three, and the outer towns are where the
 * duplicate rate collapses. Starting a query costs $0.00005, so breadth is
 * effectively free.
 */
const QUERIES_PER_RUN = 5;


const SETTINGS_KEY = "lead_prospector";

/* ─────────────────────────────── plumbing ─────────────────────────────── */

function db() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } },
  );
}

interface State {
  cursor: number;
  /** Where the LinkedIn buyer-phrase list got to. Rotates independently. */
  intentCursor: number;
  /**
   * Post ids already seen, newest last, capped.
   *
   * The sweep only ever asks for the last week, so a few hundred ids covers
   * far more history than it can return - this is a small list on purpose.
   * It lives here rather than being derived from the leads table because a
   * post we read and rejected as a vendor advert leaves no lead behind, and
   * those are most of them.
   */
  seenIntentPosts: string[];
}

async function readState(): Promise<State> {
  const { data } = await db()
    .from("settings")
    .select("value")
    .eq("key", SETTINGS_KEY)
    .maybeSingle();
  const v = (data?.value ?? {}) as Partial<State>;
  return {
    cursor: typeof v.cursor === "number" ? v.cursor : 0,
    intentCursor: typeof v.intentCursor === "number" ? v.intentCursor : 0,
    seenIntentPosts: Array.isArray(v.seenIntentPosts)
      ? v.seenIntentPosts.filter((x): x is string => typeof x === "string")
      : [],
  };
}

async function writeState(state: State): Promise<void> {
  await db().from("settings").upsert({ key: SETTINGS_KEY, value: state });
}

/**
 * Which (vertical x city) pairs this run works.
 *
 * City moves fastest, so a day's queries are one trade across several towns -
 * "the plumbers in the county" - rather than every trade in one town. That is
 * how a territory actually gets worked, and it means a single bad vertical
 * costs one day rather than sixteen.
 */
function queriesAt(cursor: number): { vertical: string; city: string; at: number }[] {
  const out: { vertical: string; city: string; at: number }[] = [];
  for (let n = 0; n < QUERIES_PER_RUN; n++) {
    const i = cursor + n;
    out.push({
      city: TERRITORY[i % TERRITORY.length],
      vertical: VERTICALS[Math.floor(i / TERRITORY.length) % VERTICALS.length],
      at: i,
    });
  }
  return out;
}

const digits = (s: unknown) => String(s ?? "").replace(/\D/g, "");
/** The registrable host of a URL, lowercased, www stripped. "" if unusable. */
const domainOf = (url: unknown): string => {
  const raw = String(url ?? "").trim();
  if (!raw) return "";
  try {
    return new URL(raw.includes("://") ? raw : `https://${raw}`).hostname
      .toLowerCase()
      .replace(/^www\./, "");
  } catch {
    return "";
  }
};

const norm = (s: unknown) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/\b(inc|llc|ltd|co|corp|company|the)\b/g, "")
    .replace(/[^a-z0-9]/g, "")
    .trim();

/* ──────────────────────────── what Apify returns ──────────────────────── */

interface Place {
  title?: string;
  categoryName?: string;
  phone?: string;
  phoneUnformatted?: string;
  website?: string;
  street?: string;
  city?: string;
  state?: string;
  postalCode?: string;
  location?: { lat?: number; lng?: number };
  placeId?: string;
  totalScore?: number;
  reviewsCount?: number;
  permanentlyClosed?: boolean;
  temporarilyClosed?: boolean;
  emails?: string[];
  linkedIns?: string[];
  facebooks?: string[];
  instagrams?: string[];
}

/* ───────────────────────────── the sweep itself ───────────────────────── */

export interface ProspectResult {
  ran: boolean;
  queries: string[];
  asked: number;
  scraped: number;
  kept: number;
  alreadyKnown: number;
  existingCustomer: number;
  unusable: number;
  /** Keepers whose lowest-rated reviews we read. */
  scanned: number;
  /** Of those, how many had a customer saying the phone goes unanswered. */
  complaints: number;
  /** LinkedIn posts read in the buying-intent lane. */
  intentPosts: number;
  /** Of those, how many were a business actually asking to buy. */
  intentBuyers: number;
  spentBeforeUsd: number;
  spentAfterUsd: number;
  notes: string[];
}

export async function runProspector(
  opts: { dryRun?: boolean } = {},
): Promise<ProspectResult> {
  const notes: string[] = [];
  const result: ProspectResult = {
    ran: false,
    queries: [],
    asked: 0,
    scraped: 0,
    kept: 0,
    alreadyKnown: 0,
    existingCustomer: 0,
    unusable: 0,
    scanned: 0,
    complaints: 0,
    intentPosts: 0,
    intentBuyers: 0,
    spentBeforeUsd: 0,
    spentAfterUsd: 0,
    notes,
  };

  if (!isApifyConfigured()) {
    notes.push("APIFY_KEY is not set - nothing to run.");
    return result;
  }

  const before = await budget();
  result.spentBeforeUsd = before.spentUsd;

  if (before.remainingUsd <= PER_PLACE) {
    notes.push(new BudgetSpent(before).message);
    return result;
  }

  // Spread what is left across the days left, so a quiet day funds a busy one
  // instead of the month ending in a wall.
  const daysLeft = before.cycleEndsAt
    ? Math.max(
        1,
        Math.ceil((Date.parse(before.cycleEndsAt) - Date.now()) / 86_400_000),
      )
    : 30;
  const dailyUsd = before.remainingUsd / daysLeft;

  const state = await readState();

  // Split the day three ways: most of it finds businesses, some asks what
  // their customers say about reaching them, and a quarter looks for the
  // rare business that has publicly said it is shopping.
  let intentUsd = dailyUsd * INTENT_SHARE;
  let scanUsd = dailyUsd * SCAN_SHARE;
  let placesUsd = dailyUsd - scanUsd - intentUsd;

  // Unless the first two cannot run at all, in which case they must not sit
  // on the money. A place costs $0.004 and five queries have to be asked, so
  // below about $0.02 a day the fit sweep is not merely small - it is zero,
  // and scanning its results is zero with it. Found on 2026-12-23, when a
  // depleted month left $0.052 a day: the fit lane asked for nothing while
  // holding three-quarters of the budget, and the intent lane was handed
  // nine posts to divide between six queries, which is too thin to find
  // anything. Rolling a dead lane's share into the live one is the whole
  // fix; it changes nothing on a healthy month, where all three run.
  const fitCanRun =
    Math.min(MAX_PLACES_PER_DAY, Math.floor(placesUsd / PER_PLACE)) >= QUERIES_PER_RUN;
  if (!fitCanRun) {
    intentUsd = dailyUsd;
    scanUsd = 0;
    placesUsd = 0;
  }

  const maxScans = Math.floor(scanUsd / COST.scan);

  /* ── 0. intent: who has said in public that they are buying ──────────── */

  // First, and guarded separately, because this is the best lead of the day
  // when it lands and the cheapest per post. A budget too thin to fund the
  // fit sweep below can still fund this one, and the early return under it
  // must not take this lane down with it.
  const maxPosts = Math.floor(intentUsd / COST.intentPost);

  if (maxPosts >= INTENT_QUERIES_PER_RUN && !opts.dryRun) {
    try {
      const { queries: intentQueries, next } = intentQueriesAt(state.intentCursor);
      const posts = await findIntentPosts({ queries: intentQueries, maxPosts });

      const seen = new Set(state.seenIntentPosts);
      const fresh = posts.filter((p) => !seen.has(p.id));
      result.intentPosts = fresh.length;

      // Advance the cursor and the memory whatever the verdicts say. A post
      // read once has been paid for; re-reading it next week to reach the
      // same answer is the one waste this lane can afford least.
      state.intentCursor = next;
      state.seenIntentPosts = [...state.seenIntentPosts, ...posts.map((p) => p.id)].slice(-500);

      const buyers = await classifyIntent(fresh);
      result.intentBuyers = buyers.length;

      if (buyers.length > 0) {
        const now = new Date().toISOString();
        const intentRows = buyers.map((b) => {
          const lead: Lead = {
            id: randomUUID(),
            companyName: b.company,
            email: b.contact && b.contact.includes("@") ? b.contact : undefined,
            phone: b.contact && !b.contact.includes("@") ? b.contact : undefined,
            city: b.region ?? undefined,
            linkedinUrl: b.url,
            source: "linkedin_intent",
            status: "new",
            description: describeIntent(b),
            // Always high. Somebody who has written down that they are
            // buying outranks every inferred lead on the board.
            priority: "high" as LeadPriority,
            tags: ["linkedin-intent", "asking-to-buy"],
            createdAt: now,
            updatedAt: now,
          };
          return { id: lead.id, status: lead.status, updated_at: now, data: lead };
        });

        const { error } = await db().from("leads").insert(intentRows);
        if (error) {
          result.intentBuyers = 0;
          notes.push(`Buying-intent leads could not be saved: ${error.message}`);
        }
      }

      notes.push(
        `Buying intent: read ${fresh.length} LinkedIn post(s), ${result.intentBuyers} were a business asking to buy.`,
      );
    } catch (err) {
      // A failed sweep costs the day its intent, not its leads.
      notes.push(
        `Buying-intent sweep failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  } else if (maxPosts < INTENT_QUERIES_PER_RUN) {
    notes.push(
      `Buying intent skipped: $${intentUsd.toFixed(3)} a day buys ${maxPosts} post(s), under the ${INTENT_QUERIES_PER_RUN} it takes to ask each phrase once.`,
    );
  }

  const places = Math.min(
    MAX_PLACES_PER_DAY,
    Math.floor(placesUsd / PER_PLACE),
  );
  if (places < QUERIES_PER_RUN) {
    notes.push(
      `Only $${dailyUsd.toFixed(3)} a day left over ${daysLeft} days - not enough to look for more businesses.`,
    );
    // The intent lane above may still have run and written leads, so this is
    // not a no-op day and its cursor must not be rolled back. Without this
    // save a thin month re-reads the same three phrases every night.
    if (!opts.dryRun) await writeState(state);
    result.ran = result.intentPosts > 0 || result.intentBuyers > 0;
    const thin = await budget();
    result.spentAfterUsd = thin.spentUsd;
    return result;
  }

  const perQuery = Math.floor(places / QUERIES_PER_RUN);
  const queries = queriesAt(state.cursor);
  result.queries = queries.map((q) => `${q.vertical} in ${q.city}`);
  result.asked = perQuery * QUERIES_PER_RUN;

  /* ── 1. fit: who is out there ─────────────────────────────────────────── */

  const found: Place[] = [];
  for (const q of queries) {
    try {
      const rows = await runActor<Place>(
        "compass/crawler-google-places",
        {
          searchStringsArray: [q.vertical],
          locationQuery: q.city,
          maxCrawledPlacesPerSearch: perQuery,
          language: "en",
          // Off on purpose - see PER_PLACE. The website still arrives with
          // the base scrape; only the email address is given up.
          scrapeContacts: false,
          // Reviews are deliberately off too. They looked like the cheapest
          // local intent signal going - a business whose customers say they
          // cannot get through is a better lead than a stranger on a forum -
          // but `reviewsFilterString` does not filter server-side: a trial
          // run was billed for exactly maxReviews on every place and not one
          // of the twelve mentioned the phone.
        },
        { maxItems: perQuery, timeoutSecs: 300 },
      );
      found.push(...rows);
    } catch (err) {
      if (err instanceof BudgetSpent) {
        notes.push(err.message);
        break;
      }
      notes.push(
        `"${q.vertical} in ${q.city}" failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  result.scraped = found.length;

  /* ── 2. where intent is, and is not ────────────────────────────

     Not on Reddit. Keyword search there was tried over four runs at $0.10 a
     sweep - two percent of a month's credit - and returned a pixel-art post
     for "8x8 alternative" and a question about lacrosse goals. A national
     forum does not hold Ventura County businesses with phone trouble.

     It is in these businesses' own Google reviews, sorted by LOWEST rating.
     Sorted by newest it looks empty, which is what the first attempt
     concluded and got wrong: newest reviews are the five-stars a business
     asks its happy customers for. See step 5 and lib/leads/complaints.ts. */

  /* ── 3. who we already know ───────────────────────────────────────────── */

  // Every lead, not just the ones in today's cities. Narrowing by city looked
  // like the cheap option and quietly broke dedupe: the table spells Ventura
  // "VENTURA" on 812 rows and "Ventura" on a handful, so `in("city", ...)`
  // matched 307 of the 1,100-odd rows in these three towns and would have
  // re-added businesses we already have. Reading all 20k phone numbers once a
  // day costs a second and cannot be fooled by a spelling.
  const knownPhones = new Set<string>();
  const knownNames = new Set<string>();

  for (let from = 0; ; from += 1000) {
    const { data, error } = await db()
      .from("leads")
      .select("phone_digits, company_name, city")
      .range(from, from + 999);
    if (error) {
      notes.push(`Could not read existing leads: ${error.message}`);
      break;
    }
    for (const r of data ?? []) {
      const p = digits((r as { phone_digits?: string }).phone_digits);
      if (p.length >= 10) knownPhones.add(p.slice(-10));
      const n = norm((r as { company_name?: string }).company_name);
      const c = norm((r as { city?: string }).city);
      if (n) knownNames.add(`${n}|${c}`);
    }
    if (!data || data.length < 1000) break;
  }

  // Never pitch a phone system to somebody we already serve. Three keys,
  // because a business rarely presents itself to Google the way it is typed
  // into an account record: the phone and the company name come from
  // `ringlogix_customers`, and the website domain from `customer_profiles`,
  // which catches the ones trading under a name we would never match.
  const customerPhones = new Set<string>();
  const customerNames = new Set<string>();
  const customerSites = new Set<string>();
  {
    // The contact column is `contact`, not `name`. Asking for `name` is not a
    // null - PostgREST errors, `data` comes back null, `?? []` swallows it,
    // and the sweep cheerfully pitches a phone system to an existing
    // customer. The error is reported rather than absorbed for that reason.
    const { data, error } = await db()
      .from("ringlogix_customers")
      .select("company, contact, phone");
    if (error) notes.push(`Could not read customers to exclude them: ${error.message}`);
    for (const c of data ?? []) {
      const row = c as { company?: string; contact?: string; phone?: string };
      const p = digits(row.phone);
      if (p.length >= 10) customerPhones.add(p.slice(-10));
      for (const n of [row.company, row.contact]) {
        const k = norm(n);
        if (k) customerNames.add(k);
      }
    }
  }
  {
    const { data, error } = await db().from("customer_profiles").select("website");
    if (error) notes.push(`Could not read customer websites: ${error.message}`);
    for (const c of data ?? []) {
      const host = domainOf((c as { website?: string }).website);
      if (host) customerSites.add(host);
    }
  }

  /* ── 4. judge, score, write ───────────────────────────────────────────── */

  const now = new Date().toISOString();
  const rows: { id: string; status: string; updated_at: string; data: Lead }[] = [];
  const seenThisRun = new Set<string>();
  /** Keeper -> the listing it came from, for the complaint scan below. */
  const placeOf = new Map<string, { placeId: string; reviews: number }>();

  for (const p of found) {
    const name = String(p.title ?? "").trim();
    const phone = digits(p.phoneUnformatted ?? p.phone);
    const city = String(p.city ?? "").trim();

    if (!name || phone.length < 10 || p.permanentlyClosed) {
      result.unusable++;
      continue;
    }

    const phoneKey = phone.slice(-10);
    const nameKey = `${norm(name)}|${norm(city)}`;

    if (seenThisRun.has(phoneKey) || seenThisRun.has(nameKey)) {
      result.alreadyKnown++;
      continue;
    }
    if (
      customerPhones.has(phoneKey) ||
      customerNames.has(norm(name)) ||
      (domainOf(p.website) && customerSites.has(domainOf(p.website)))
    ) {
      result.existingCustomer++;
      continue;
    }
    if (knownPhones.has(phoneKey) || knownNames.has(nameKey)) {
      result.alreadyKnown++;
      continue;
    }
    seenThisRun.add(phoneKey);
    seenThisRun.add(nameKey);

    // Fit, scored from the listing alone. A complaint found in step 5
    // overrides this: somebody whose customers say the phone goes unanswered
    // is worth ringing whether or not they have a website.
    let score = 0;
    if (p.website) score += 2;
    if ((p.reviewsCount ?? 0) >= 10) score += 1;
    if ((p.reviewsCount ?? 0) >= 100) score += 1;

    const priority: LeadPriority = score >= 3 ? "medium" : "low";

    const why: string[] = [`${p.categoryName ?? "Business"} in ${city || "the territory"}.`];
    if (p.reviewsCount)
      why.push(
        `${p.reviewsCount} Google reviews${p.totalScore ? ` at ${p.totalScore.toFixed(1)}` : ""}.`,
      );
    if (!p.website) why.push("No website found, so no provider could be identified.");

    const lead: Lead = {
      id: randomUUID(),
      companyName: name,
      businessType: p.categoryName,
      phone: p.phone ?? phone,
      email: p.emails?.[0],
      website: p.website,
      street: p.street,
      city,
      state: p.state,
      zip: p.postalCode,
      lat: p.location?.lat,
      lon: p.location?.lng,
      linkedinUrl: p.linkedIns?.[0],
      facebookUrl: p.facebooks?.[0],
      instagramUrl: p.instagrams?.[0],
      source: "prospector",
      mapsPlaceId: p.placeId,
      status: "new",
      description: why.join("\n"),
      priority,
      tags: ["prospector", ...(p.categoryName ? [p.categoryName.toLowerCase()] : [])],
      createdAt: now,
      updatedAt: now,
    };

    rows.push({ id: lead.id, status: lead.status, updated_at: now, data: lead });
    if (p.placeId) placeOf.set(lead.id, { placeId: p.placeId, reviews: p.reviewsCount ?? 0 });
  }

  /* ── 5. intent: what their customers say about reaching them ──────────── */

  // Keepers only, busiest first. A business with more reviews is likelier to
  // have attracted a one-star, so the same money buys more answers.
  const scanTargets = rows
    .map((r) => ({ row: r, place: placeOf.get(r.id) }))
    .filter((t): t is { row: typeof rows[number]; place: { placeId: string; reviews: number } } =>
      Boolean(t.place) && t.place!.reviews >= MIN_REVIEWS_TO_SCAN)
    .sort((a, b) => b.place.reviews - a.place.reviews)
    .slice(0, maxScans);

  if (scanTargets.length > 0) {
    try {
      const complaints = await findPhoneComplaints(scanTargets.map((t) => t.place.placeId));
      result.scanned = scanTargets.length;
      result.complaints = complaints.size;

      for (const t of scanTargets) {
        const c = complaints.get(t.place.placeId);
        if (!c) continue;
        const lead = t.row.data;
        // The quote leads the description: it is the reason to ring, and the
        // caller should see it before the fit reasoning underneath it.
        lead.description = [
          `A customer, ${c.when || "undated"}, ${c.stars}-star: "${c.quote}"`,
          "",
          lead.description ?? "",
        ].join("\n").trim();
        lead.priority = "high";
        lead.tags = [...(lead.tags ?? []), "phone-complaint"];
        lead.nextStep = "Open with the review - they already know this is a problem";
      }
    } catch (err) {
      // A failed scan costs the day its intent, not its leads. The rows are
      // built and about to be written either way.
      notes.push(
        `Could not read reviews: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  if (!opts.dryRun && rows.length) {
    const { error } = await db().from("leads").insert(rows);
    if (error) notes.push(`Writing leads failed: ${error.message}`);
    else result.kept = rows.length;
  } else {
    result.kept = rows.length;
    if (opts.dryRun) notes.push("Dry run - nothing was written.");
  }

  if (!opts.dryRun) {
    state.cursor = (state.cursor + QUERIES_PER_RUN) % (TERRITORY.length * VERTICALS.length);
    await writeState(state);
  }

  const after = await budget();
  result.spentAfterUsd = after.spentUsd;
  result.ran = true;

  if (result.scanned > 0) {
    notes.push(
      `Read the lowest-rated reviews of ${result.scanned} keeper${result.scanned === 1 ? "" : "s"}; ` +
        `${result.complaints} had a customer saying the phone goes unanswered.`,
    );
  }

  notes.push(
    `Spent $${(after.spentUsd - before.spentUsd).toFixed(3)} this run; ` +
      `$${after.remainingUsd.toFixed(2)} left of the month.`,
  );

  return result;
}

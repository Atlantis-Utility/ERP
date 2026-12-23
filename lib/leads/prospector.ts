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
import { budget, BudgetSpent, isApifyConfigured, runActor } from "@/lib/apify";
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
};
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

  const places = Math.min(
    MAX_PLACES_PER_DAY,
    Math.floor(dailyUsd / PER_PLACE),
  );
  if (places < QUERIES_PER_RUN) {
    notes.push(
      `Only $${dailyUsd.toFixed(3)} a day left over ${daysLeft} days - not enough for a run.`,
    );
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

  /* ── 2. intent: not bought here ───────────────────────────────────────

     There is no intent sweep. Reddit keyword search was tried over four
     runs and cost $0.10 a sweep - two percent of a month's credit - while
     returning a pixel-art post for "8x8 alternative" and a question about
     lacrosse goals. The phrases do not match as phrases, and a national
     forum does not hold Ventura County businesses with phone trouble
     anyway. That money buys twenty-five more local businesses instead.

     If intent is wanted later, the place to find it is Google reviews of
     these same businesses - but `reviewsFilterString` does not filter
     server-side, so it would have to be paid for unfiltered.             */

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

    // Fit only. Nothing here knows whether this business is unhappy with its
    // phones - that is what the intent sweep is for, and it does not match
    // back to a local business. A lead from this sweep is a good-shaped
    // stranger, and is scored and described as exactly that.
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

  notes.push(
    `Spent $${(after.spentUsd - before.spentUsd).toFixed(3)} this run; ` +
      `$${after.remainingUsd.toFixed(2)} left of the month.`,
  );

  return result;
}

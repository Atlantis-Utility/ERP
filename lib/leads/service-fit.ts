/**
 * What we could sell a business the sweep found.
 *
 * The sweep buys a Google Places record: name, trade, town, phone, website,
 * a rating. Nothing in that says what phone system they run today or who
 * their ISP is - so this cannot know what they need, and does not pretend
 * to. What it does is answer the question a caller actually has before
 * dialling: "what am I ringing this plumber about?"
 *
 * Every suggestion is derived from the trade and from the handful of signals
 * the record carries, and each one states its reasoning, so a caller can
 * disagree with it on the row instead of discovering mid-call that it was
 * guessing.
 *
 * The catalogue is what Atlantis actually runs for customers today - the
 * RingLogix hosted phone platform and its ATAs, the fixed wireless and
 * failover on customer_profiles, the UniFi networks on /sites, the AI
 * receptionist and call queues in production on the Pizza Man Dans call
 * centre. Nothing aspirational: a lead should never be rung about something
 * we would then have to go and build.
 */

export type ServiceKey =
  | "phone"
  | "queue"
  | "ai"
  | "sms"
  | "internet"
  | "failover"
  | "wifi"
  | "ata"
  | "multisite";

export const SERVICES: Record<ServiceKey, { label: string; blurb: string }> = {
  phone:     { label: "Hosted phone",   blurb: "Cloud phone system - desk phones, softphones, voicemail to email" },
  queue:     { label: "Call queue",     blurb: "Auto attendant and queues, so a second caller waits instead of hearing a busy tone" },
  ai:        { label: "AI receptionist", blurb: "Answers, takes the detail, and passes on what it can't handle" },
  sms:       { label: "Business texting", blurb: "Text from the business number, with a shared inbox the whole team sees" },
  internet:  { label: "Internet",       blurb: "Fixed wireless, installed and supported by us" },
  failover:  { label: "Failover",       blurb: "A second line that takes over when the first one drops" },
  wifi:      { label: "UniFi network",  blurb: "Managed network and guest wifi, monitored from here" },
  ata:       { label: "Fax / alarm line", blurb: "An ATA keeps an existing fax, alarm or lift line working on VoIP" },
  multisite: { label: "Multi-site",     blurb: "One phone system and one network across every location" },
};

export interface ServiceFit {
  key: ServiceKey;
  label: string;
  /** Why this trade, in a sentence a caller can repeat or reject. */
  why: string;
}

/** Trades grouped by the shape of their phone and network problem, not by SIC code. */
const FIELD = [
  "plumber", "hvac contractor", "roofing contractor", "electrician", "landscaper",
  "pest control service", "heating contractor", "air conditioning contractor",
  "general contractor", "garage door supplier", "locksmith",
];

const CLINIC = [
  "medical clinic", "dental clinic", "veterinary clinic", "physical therapy clinic",
  "dialysis center", "doctor", "dentist", "veterinarian", "chiropractor", "optometrist",
];

const PROFESSIONAL = [
  "law firm", "accounting firm", "insurance agency", "lawyer", "accountant",
  "real estate agency", "tax preparation service",
];

const RETAIL = [
  "hardware store", "flooring store", "garden center", "florist", "print shop",
  "furniture store", "clothing store", "grocery store", "pharmacy",
];

const VEHICLE = ["auto repair shop", "tire shop", "car dealer", "body shop", "car wash"];

const MULTISITE = ["property management company", "storage facility", "self-storage facility"];

const FOOD = ["restaurant", "pizza restaurant", "cafe", "coffee shop", "bakery", "bar"];

const has = (list: string[], trade: string) =>
  list.some((t) => trade === t || trade.includes(t) || t.includes(trade));

/**
 * The customer complaint the sweep stored, if it found one.
 *
 * Written as the first line of the description so it survives every list,
 * export and drawer in the app without any of them needing to know about it.
 */
export function quoteFrom(description: string | undefined): string | null {
  const first = String(description ?? "").split("\n")[0].trim();
  return /^A customer, .+-star: ".*"$/.test(first) ? first : null;
}

export interface LeadLike {
  companyName?: string;
  businessType?: string;
  description?: string;
  website?: string;
  city?: string;
}

/**
 * Why this one is on the board, in its own data.
 *
 * Every line here is checkable against the row it sits on. None of it is an
 * intent signal and none of it should be read as one: two attempts at buying
 * real intent were measured and both failed (a Reddit sweep that returned
 * pixel art for "8x8 alternative", and 30 newest Google reviews across three
 * busy plumbers that contained not one complaint about the phone). What the
 * sweep buys is a business the right shape, in the right town - so the reason
 * says exactly that, rather than implying somebody asked us to call.
 *
 * `alsoIn` is the towns the same name was found in elsewhere on the board,
 * worked out by the page from what it loaded; multi-site is the one thing on
 * this list that is a reason in its own right.
 */
export function captureReasons(lead: LeadLike, alsoIn: string[] = []): string[] {
  const out: string[] = [];

  // A complaint outranks everything else here, and is the only line on this
  // list that somebody actually said. The sweep writes it as the first line
  // of the description - see lib/leads/complaints.ts.
  const quote = quoteFrom(lead.description);
  if (quote) out.push(quote);

  const trade = (lead.businessType ?? "").trim();
  const m = /(\d+)\s+Google reviews? at\s+([\d.]+)/i.exec(lead.description ?? "");
  const reviews = Number(m?.[1] ?? 0);
  const stars = m?.[2];

  if (alsoIn.length > 0) {
    out.push(
      `Same name also in ${alsoIn.slice(0, 3).join(", ")} - one phone system across ${alsoIn.length + 1} sites`,
    );
  }
  if (trade && lead.city) out.push(`${trade} in ${lead.city}, the trades and towns we already serve`);
  else if (trade) out.push(`${trade}, one of the trades we already serve`);

  if (reviews >= 500) out.push(`${reviews.toLocaleString()} Google reviews - the phone rings all day here`);
  else if (reviews >= 100) out.push(`${reviews} reviews at ${stars} - busy, and keeping customers happy`);
  else if (reviews >= 10) out.push(`${reviews} reviews at ${stars} - a real, trading business`);
  else if (reviews > 0) out.push(`Only ${reviews} reviews, so small or new - may be setting up now`);

  if (!lead.website) out.push("No website on the listing, so the whole setup is likely overdue a look");

  return out;
}

/**
 * What to ring them about, strongest reason first.
 *
 * Returns at most four: a caller who has to read seven chips reads none.
 */
export function serviceFit(lead: {
  businessType?: string;
  description?: string;
  website?: string;
}): ServiceFit[] {
  const trade = (lead.businessType ?? "").trim().toLowerCase();
  const fits: ServiceFit[] = [];
  const add = (key: ServiceKey, why: string) => {
    if (!fits.some((f) => f.key === key)) fits.push({ key, label: SERVICES[key].label, why });
  };

  if (has(FIELD, trade)) {
    add("phone", "Field trade: a missed call is a lost job, and the crew is never at the desk");
    add("sms", "Customers text a tradesman. One business number everybody can answer beats five mobiles");
    add("queue", "One line, several vans - a second caller should wait, not get a busy tone");
  } else if (has(CLINIC, trade)) {
    add("queue", "Appointment calls arrive in bursts at opening and after lunch");
    add("phone", "Front desk phones, voicemail to email, and a line that doesn't go down with the router");
    add("ata", "Clinics still fax. An ATA keeps that line working on a modern system");
    add("failover", "Booking and records are online - a dead line is a closed morning");
  } else if (has(PROFESSIONAL, trade)) {
    add("phone", "Client calls are the business, and most of these run on a system older than the office");
    add("failover", "A dropped line during a client call costs more than the second circuit");
    add("sms", "Clients chase paperwork by text now, and it shouldn't land on a personal mobile");
  } else if (has(FOOD, trade)) {
    add("ai", "Takeout orders at 6pm are more calls than anyone can answer - we run exactly this for a local chain");
    add("phone", "One number, several handsets, and a line that survives the card terminal");
    add("wifi", "Guest wifi kept off the till network");
  } else if (has(VEHICLE, trade)) {
    add("phone", "Quote calls all day, and nobody is sitting at a desk to take them");
    add("sms", "\"Your car's ready\" is a text, not a voicemail");
    add("wifi", "Waiting-room wifi, separate from the shop's own network");
  } else if (has(MULTISITE, trade)) {
    add("multisite", "Several sites, one phone system and one network across all of them");
    add("phone", "Calls that follow the person rather than the building");
    add("wifi", "Managed network per site, monitored from one place");
  } else if (has(RETAIL, trade)) {
    add("phone", "Shop phone, hold music, and a number that isn't somebody's mobile");
    add("failover", "The card terminal goes down with the internet. A second line keeps the till open");
    add("wifi", "Guest wifi kept off the till network");
  } else {
    add("phone", "Hosted phone is the first conversation with almost any business this size");
    add("internet", "We supply the line as well as the phones, which most providers don't");
  }

  // Signals from the record itself, which outrank nothing but are worth
  // adding: a busy business has a queueing problem whatever its trade.
  const reviews = Number(/(\d+)\s+Google reviews?/i.exec(lead.description ?? "")?.[1] ?? 0);
  if (reviews >= 100) {
    add("queue", `${reviews} Google reviews - busy enough that calls stack up`);
  }
  if (!lead.website) {
    add("internet", "No website on their listing, so the whole setup is likely due a look");
  }

  return fits.slice(0, 4);
}

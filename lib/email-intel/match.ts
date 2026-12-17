/**
 * Placing a sender against the customer list, by rules alone.
 *
 * This runs before the model and decides what the model never has to look
 * at. Measured on a real 30-day window of 135 distinct senders: 11 internal,
 * 6 already on file, 13 placeable by domain, 7 free-mail, and 98 business
 * domains that are overwhelmingly vendors and robots - ringlogix.com,
 * gdms.cloud, linkedin.com, notification addresses. Sending all 135 to a
 * model every night would be paying to be told about LinkedIn again.
 *
 * So: rules answer everything they can answer with certainty, and the model
 * is asked only about the residue. The division is on purpose - matching is
 * deterministic and debuggable, judgment is not.
 */

import type { PortalCustomer } from "../ringlogix-portal";

/**
 * Mailbox providers where the domain says nothing about the employer.
 *
 * A gmail.com sender cannot be placed by domain at all, which does not make
 * them unimportant - Green Thumb Nursery's contact writes from pacbell.net.
 * These go to review with the domain signal explicitly absent, rather than
 * being guessed at or dropped.
 */
export const FREEMAIL_DOMAINS = new Set([
  "gmail.com", "yahoo.com", "hotmail.com", "outlook.com", "aol.com", "icloud.com",
  "me.com", "mac.com", "msn.com", "live.com", "comcast.net", "verizon.net",
  "sbcglobal.net", "att.net", "pacbell.net", "cox.net", "charter.net",
  "roadrunner.com", "earthlink.net", "protonmail.com", "proton.me", "ymail.com",
]);

/**
 * Domains that are never a customer contact.
 *
 * Two kinds, kept in one list because they are treated identically: our own
 * suppliers and platforms (we correspond with them, they are not customers),
 * and machine senders. Everything here was observed in a real month of mail.
 *
 * A domain landing here is a decision not to ask the model about it, so the
 * bar is "could this ever be a customer contact" - not "is this useful mail".
 * Entries are matched on the domain and all its subdomains.
 */
const NEVER_A_CONTACT = [
  // Our own vendors and the platforms we run on
  "ringlogix.com", "ringlogix2.zohodesk.com", "gdms.cloud", "grandstream.com",
  "simplelogin.net", "lytwave.com", "gohighlevel.com", "gohighlevelassist.freshdesk.com",
  "t-mobile.com", "t-mobileforbusiness.t-mobile.com", "spectrum.com", "frontier.com",
  "unifi.ui.com", "ui.com", "alternativepayments.io", "notifications.alternativepayments.io",
  // Platforms and notification senders
  "linkedin.com", "slack.com", "google.com", "microsoft.com", "microsoftonline.com",
  "sharepointonline.com", "teams.mail.microsoft", "office.com", "docusign.net",
  "faxzero.com", "intuit.com", "quickbooks.com", "mailchimp.com", "sendgrid.net",
  "amazonses.com", "zoom.us", "calendly.com", "indeed.com", "ziprecruiter.com",
  "talentssi.com", "github.com", "vercel.com", "supabase.io", "atlassian.net",
];

/**
 * Local-parts that are a machine regardless of domain.
 *
 * Matched as whole words against the part before the @, so `noreply` and
 * `no-reply` both hit while a real person called `norma` does not.
 */
const MACHINE_LOCALPARTS = [
  "noreply", "no-reply", "donotreply", "do-not-reply", "notifications", "notification",
  "mailer-daemon", "postmaster", "bounce", "bounces", "automated", "auto-confirm",
  "alerts", "alert", "updates", "newsletter", "marketing", "unsubscribe",
];

export const OUR_DOMAIN = "atlantisutility.com";

export function domainOf(address: string): string {
  return address.toLowerCase().split("@")[1] ?? "";
}

function domainMatches(domain: string, pattern: string): boolean {
  return domain === pattern || domain.endsWith(`.${pattern}`);
}

export function isFreemail(address: string): boolean {
  return FREEMAIL_DOMAINS.has(domainOf(address));
}

export function isInternal(address: string): boolean {
  return domainMatches(domainOf(address), OUR_DOMAIN);
}

/** A sender the rules refuse outright - never shown, never sent to the model. */
export function isNeverAContact(address: string): boolean {
  const domain = domainOf(address);
  if (NEVER_A_CONTACT.some((p) => domainMatches(domain, p))) return true;

  const local = address.toLowerCase().split("@")[0] ?? "";
  const words = local.split(/[^a-z0-9]+/).filter(Boolean);
  return MACHINE_LOCALPARTS.some((m) => {
    const mWords = m.split("-");
    if (mWords.length > 1) return local.replace(/[^a-z]/g, "").includes(m.replace(/-/g, ""));
    return words.includes(m);
  });
}

// ── The customer index ───────────────────────────────────────────────────

export interface CustomerIndexEntry {
  customerId: string;
  customerName: string;
}

export interface CustomerIndex {
  /** Email domain -> the customer that owns it. Free-mail domains excluded. */
  byDomain: Map<string, CustomerIndexEntry>;
  /** Every address already on file anywhere, so a known contact is not re-proposed. */
  knownAddresses: Set<string>;
  /** customerId -> name, for naming a customer in a review item. */
  nameById: Map<string, string>;
  /**
   * Our own people's names, lowercased.
   *
   * Staff write from personal addresses - a measured fortnight had the
   * owner's own gmail and a colleague's in the inbox - and on the domain
   * alone those are indistinguishable from a customer's personal mailbox.
   * Without this the nightly pass proposes adding your own colleagues as
   * contacts on somebody's account, which is the one suggestion guaranteed
   * to make the whole queue look untrustworthy.
   */
  employeeNames: Set<string>;
}

export interface ProfileContact {
  email?: string;
  phone?: string;
  name?: string;
}

/**
 * Build the lookup from the customer list plus the stored contact overlay.
 *
 * A domain claimed by two customers is dropped rather than guessed. That
 * happens with franchise groups - two Slice House locations under one
 * slicehouse.com - and picking whichever row sorted first would file
 * Burbank's mail under Thousand Oaks silently. Ambiguous is a thing the
 * review queue can say; wrong is not.
 */
export function buildCustomerIndex(
  customers: PortalCustomer[],
  profiles: { customer_id: string; contacts?: ProfileContact[] | null }[],
  employees: { name?: string | null }[] = [],
): CustomerIndex {
  const byDomain = new Map<string, CustomerIndexEntry>();
  const ambiguous = new Set<string>();
  const knownAddresses = new Set<string>();
  const nameById = new Map<string, string>();

  const claim = (domain: string, entry: CustomerIndexEntry) => {
    if (!domain || FREEMAIL_DOMAINS.has(domain) || domainMatches(domain, OUR_DOMAIN)) return;
    if (NEVER_A_CONTACT.some((p) => domainMatches(domain, p))) return;
    const existing = byDomain.get(domain);
    if (existing && existing.customerId !== entry.customerId) {
      ambiguous.add(domain);
      return;
    }
    byDomain.set(domain, entry);
  };

  for (const c of customers) {
    if (!c.id) continue;
    nameById.set(c.id, c.company);
    const email = c.email?.toLowerCase().trim();
    if (email && email.includes("@")) {
      knownAddresses.add(email);
      claim(domainOf(email), { customerId: c.id, customerName: c.company });
    }
  }

  for (const p of profiles) {
    for (const contact of p.contacts ?? []) {
      const email = contact.email?.toLowerCase().trim();
      if (!email || !email.includes("@")) continue;
      knownAddresses.add(email);
      claim(domainOf(email), {
        customerId: p.customer_id,
        customerName: nameById.get(p.customer_id) ?? "",
      });
    }
  }

  for (const d of ambiguous) byDomain.delete(d);

  const employeeNames = new Set(
    employees
      .map((e) => String(e.name ?? "").trim().toLowerCase())
      // A one-word name is too weak to match on - "Geena" would swallow
      // every customer contact who happens to share a first name. Only
      // full names are trusted, and a single-name employee writing from a
      // personal address goes to review like anybody else.
      .filter((n) => n.length > 3 && n.includes(" ")),
  );

  return { byDomain, knownAddresses, nameById, employeeNames };
}

// ── Classifying one sender ───────────────────────────────────────────────

export type RuleVerdict =
  | { kind: "internal"; reason: string }
  | { kind: "known"; reason: string }
  | { kind: "vendor"; reason: string }
  | { kind: "candidate"; customerId: string | null; customerName: string | null; reason: string };

/**
 * What the rules can say about a sender on their own.
 *
 * Only `candidate` goes on to the model. The others are final: they are
 * facts about the address, not judgements about the person.
 */
export function classifyByRules(
  address: string,
  index: CustomerIndex,
  displayName = "",
): RuleVerdict {
  const addr = address.toLowerCase().trim();

  if (isInternal(addr)) return { kind: "internal", reason: "Our own domain" };

  // One of us, writing from a personal mailbox.
  const name = displayName.trim().toLowerCase();
  if (name && index.employeeNames.has(name)) {
    return { kind: "internal", reason: `${displayName} works here` };
  }
  if (index.knownAddresses.has(addr)) return { kind: "known", reason: "Already on file" };
  if (isNeverAContact(addr)) {
    return { kind: "vendor", reason: `Vendor or automated sender (${domainOf(addr)})` };
  }

  const matched = index.byDomain.get(domainOf(addr));
  if (matched) {
    return {
      kind: "candidate",
      customerId: matched.customerId,
      customerName: matched.customerName,
      reason: `Domain ${domainOf(addr)} belongs to ${matched.customerName}`,
    };
  }

  if (isFreemail(addr)) {
    return {
      kind: "candidate",
      customerId: null,
      customerName: null,
      reason: "Personal mailbox - the domain says nothing about who they work for",
    };
  }

  return {
    kind: "candidate",
    customerId: null,
    customerName: null,
    reason: `Business domain ${domainOf(addr)} matches no customer on file`,
  };
}

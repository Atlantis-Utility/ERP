/**
 * What the agent is allowed to answer from.
 *
 * The whole safety story of this feature is here rather than in the prompt.
 * A drafted reply may only restate a fact that appears in this file's output,
 * each one carrying where it came from, so a draft can be checked against the
 * ERP rather than trusted. The model is told it may not answer beyond these;
 * that instruction is only credible because the list is short and typed.
 *
 * Three things are deliberately absent:
 *
 *   Money.      Balances in the ERP come from a portal sync that can be a
 *               week stale and sat six days behind reality this month. A
 *               drafted reply stating a balance would be wrong often enough
 *               to matter, and wrong about money is the expensive kind.
 *
 *   Credentials. The vault is not read here and must not be. No support
 *               answer needs a password, and a draft that quoted one would
 *               put it in a mailbox and then in a sent folder.
 *
 *   Anything about another customer. Facts are scoped to the one customer
 *               the sender belongs to. A question that cannot be answered
 *               inside that scope is one for a person.
 */

import { createClient } from "@supabase/supabase-js";
import { domainOf, isFreemail } from "./match";
import { readMirror } from "@/lib/db/ringlogix-mirror";

export interface Fact {
  /** What the fact says, in a sentence a reply could restate. */
  says: string;
  /** Where it came from, so a human can check it. */
  from: string;
}

export interface CustomerFacts {
  customerId: string | null;
  customerName: string | null;
  facts: Fact[];
}

function db() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } },
  );
}

const d10 = (s: string) => s.replace(/\D/g, "").replace(/^1(\d{10})$/, "$1");

function pretty(n: string): string {
  const d = d10(n);
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : n;
}

/**
 * Everything we can say about the customer this address belongs to.
 *
 * Returns an empty fact list rather than throwing when the sender cannot be
 * placed. "We do not know who this is" is a normal outcome - most senders are
 * vendors - and it has a correct handling: do not draft.
 */
export async function factsFor(address: string): Promise<CustomerFacts> {
  const supa = db();
  const domain = domainOf(address);
  const empty: CustomerFacts = { customerId: null, customerName: null, facts: [] };
  if (!domain) return empty;

  // ── Which customer? ────────────────────────────────────────────────────
  // Matched on an address already on file first, because that is exact. The
  // domain is the fallback, and a domain two customers share is not matched
  // at all - the same rule buildCustomerIndex uses, for the same reason.
  const { data: profiles } = await supa
    .from("customer_profiles")
    .select("customer_id, address, isp, backup_isp, static_ips, contacts, website, hours, isp_accounts");

  // Two sources of known addresses, not one. The profile contacts are the
  // richer record but exist on only a handful of accounts; the billing
  // address on the RingLogix account is set on every one of them. Using
  // only the first meant almost nothing could be placed, so almost nothing
  // could be answered.
  const { data: accounts } = await supa
    .from("ringlogix_customers")
    .select("id, company, status, phone, contact, email");

  const lower = address.toLowerCase().trim();
  let customerId: string | null = null;
  const domainOwners = new Set<string>();

  // A freemail domain says nothing about who someone is: matching on
  // gmail.com would hand one customer's details to anyone with a Gmail
  // address. Exact addresses there still count.
  const domainIsUsable = Boolean(domain) && !isFreemail(address);

  const note = (email: unknown, id: unknown) => {
    const e = String(email ?? "").toLowerCase().trim();
    if (!e.includes("@")) return;
    if (e === lower) customerId = String(id);
    if (domainIsUsable && domainOf(e) === domain) domainOwners.add(String(id));
  };

  for (const p of profiles ?? []) {
    for (const c of (p.contacts ?? []) as { email?: string }[]) note(c.email, p.customer_id);
  }
  for (const a of accounts ?? []) note(a.email, a.id);

  if (!customerId) {
    if (domainOwners.size === 1) customerId = [...domainOwners][0];
    else return empty; // unknown, or shared between customers - either way, not ours to answer
  }

  return gather(customerId, profiles ?? [], accounts ?? []);
}

/**
 * The same facts, from a customer id rather than an address.
 *
 * The revise loop needs this: it holds the id on the stored draft, but not
 * the address the draft was raised from.
 */
export async function factsForCustomer(customerId: string): Promise<CustomerFacts> {
  const supa = db();
  const { data: profiles } = await supa
    .from("customer_profiles")
    .select("customer_id, address, isp, backup_isp, static_ips, contacts, website, hours, isp_accounts");
  const { data: accounts } = await supa
    .from("ringlogix_customers")
    .select("id, company, status, phone, contact, email");
  return gather(customerId, profiles ?? [], accounts ?? []);
}

type ProfileRow = Record<string, unknown> & { customer_id: unknown };
type AccountRow = Record<string, unknown> & { id: unknown };

async function gather(
  customerId: string,
  profileRows: ProfileRow[],
  accountRows: AccountRow[],
): Promise<CustomerFacts> {
  const supa = db();
  const profiles = profileRows as unknown as {
    customer_id: unknown;
    address?: string;
    isp?: string;
    backup_isp?: string;
    static_ips?: unknown;
    website?: string;
    hours?: unknown;
    isp_accounts?: unknown;
  }[];
  const customer =
    (accountRows as unknown as { id: unknown; company?: string; status?: string }[]).find(
      (a) => String(a.id) === customerId,
    ) ?? null;

  const name = String(customer?.company ?? "").trim() || null;
  const facts: Fact[] = [];
  const profile = profiles.find((p) => String(p.customer_id) === customerId);

  // ── Where they are, and what runs there ────────────────────────────────
  if (profile?.address) {
    facts.push({ says: `Their address on file is ${profile.address}.`, from: "ERP customer profile" });
  }
  if (profile?.isp) {
    const bk = profile.backup_isp ? `, with ${profile.backup_isp} as backup` : "";
    facts.push({ says: `Their internet is ${profile.isp}${bk}.`, from: "ERP customer profile" });
  }
  const ips = (profile?.static_ips ?? []) as { ip?: string; vlan?: string }[];
  if (ips.length) {
    facts.push({
      says: `Static IPs on file: ${ips.map((i) => i.ip).filter(Boolean).join(", ")}.`,
      from: "ERP customer profile",
    });
  }
  const ispAccounts = (profile?.isp_accounts ?? []) as {
    provider?: string;
    accountNumber?: string;
    serviceAddress?: string;
  }[];
  for (const a of ispAccounts.slice(0, 3)) {
    if (!a?.provider || !a?.accountNumber) continue;
    const at = a.serviceAddress ? ` for ${a.serviceAddress}` : "";
    facts.push({
      says: `Their ${a.provider} account number${at} is ${a.accountNumber}.`,
      from: "ERP customer profile",
    });
  }

  // `hours` is an object, and an empty one is still truthy - stated straight
  // it renders as "[object Object]", which is how it read before this.
  const hours = Object.entries((profile?.hours ?? {}) as Record<string, unknown>)
    .filter(([, v]) => String(v ?? "").trim())
    .map(([day, v]) => `${day} ${String(v).trim()}`);
  if (hours.length) {
    facts.push({ says: `Their opening hours on file are ${hours.join(", ")}.`, from: "ERP customer profile" });
  }
  if (profile?.website) {
    facts.push({ says: `Their website on file is ${profile.website}.`, from: "ERP customer profile" });
  }
  if (customer?.status) {
    facts.push({ says: `Their account status is ${customer.status}.`, from: "RingLogix account record" });
  }

  // ── Their numbers, read from the mirror ────────────────────────────────
  // The mirror, not the live API: a support reply is not worth a round trip
  // to RingLogix, and the mirror is refreshed every half hour.
  const mirror = await readMirror<Record<string, unknown>[]>("dids");
  const dids = mirror?.payload ?? [];
  const theirs = dids.filter((r) => String(r.to_host ?? "") === customerId);
  if (theirs.length) {
    const listed = theirs
      .map((r) => {
        const n = pretty(String(r.matchrule ?? r.to_user ?? ""));
        const d = String(r.plan_description ?? "").replace(/\s+/g, " ").trim();
        return d ? `${n} (${d})` : n;
      })
      .slice(0, 12);
    facts.push({
      says: `We host ${theirs.length} number${theirs.length === 1 ? "" : "s"} for them: ${listed.join(", ")}.`,
      from: "RingLogix DID table",
    });
  } else {
    facts.push({
      says: "We do not host any phone numbers for them on our platform.",
      from: "RingLogix DID table",
    });
  }

  // ── Their network, where we manage it ──────────────────────────────────
  const { data: unifi } = await supa
    .from("customer_unifi_sites")
    .select("site_name")
    .eq("customer_id", customerId)
    .maybeSingle();
  if (unifi?.site_name) {
    facts.push({
      says: `We manage their network: UniFi site "${unifi.site_name}".`,
      from: "ERP UniFi link",
    });
  }

  // ── Their extensions, where the mirror has them ────────────────────────
  // Scoped per customer, so this is a fact only for the accounts the mirror
  // has actually pulled. Absent is absent - never answered as "they have none".
  const subs = await readMirror<Record<string, unknown>[]>(`subscribers:${customerId}`);
  const people = (subs?.payload ?? []).filter((r) => String(r.user ?? "").trim());
  if (people.length) {
    const listed = people
      .map((r) => {
        const who = `${r.first_name ?? ""} ${r.last_name ?? ""}`.replace(/\s+/g, " ").trim();
        return who ? `${r.user} (${who})` : String(r.user);
      })
      .slice(0, 20);
    facts.push({
      says: `They have ${people.length} extension${people.length === 1 ? "" : "s"}: ${listed.join(", ")}.`,
      from: "RingLogix subscriber list",
    });
  }

  // Tickets are deliberately not here. The `tickets` table carries no
  // subject and no customer reference, so there is no way to tie one to this
  // sender - and a query that cannot work is worse than an absent fact,
  // because it fails silently and looks like "they have no open tickets".

  return { customerId, customerName: name, facts };
}

/** The facts as a block the drafter reads, numbered so it can cite them. */
export function factsBrief(f: CustomerFacts): string {
  if (!f.facts.length) return "We hold no facts about this sender's company.";
  return [
    `Everything the ERP holds about ${f.customerName ?? `customer ${f.customerId}`}:`,
    ...f.facts.map((x, i) => `${i + 1}. ${x.says}  [${x.from}]`),
  ].join("\n");
}

"use client";

import { Fragment, use, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import Header from "@/components/layout/Header";
import ExportMenu from "@/components/ui/ExportMenu";
import CopyButton from "@/components/ui/CopyButton";
import CustomerUnifiPanel from "@/components/customers/CustomerUnifiPanel";
import EditCustomerDetailsDrawer from "@/components/customers/EditCustomerDetailsDrawer";
import CustomerFiles from "@/components/customers/CustomerFiles";
import IspLookupLink from "@/components/customers/IspLookupLink";
import OfficeHours from "@/components/customers/OfficeHours";
import { emptyHours } from "@/lib/customer-hours";
import { useCustomerFileSummary, formatFileSize } from "@/lib/db/customer-files";
import { getCustomerProfile, hasSimDetail, DEFAULT_CONTACT_ID, type CustomerProfileOverlay, type StaticIpConfig } from "@/lib/db/customer-profiles";
import { getUnifiLink } from "@/lib/db/unifi-links";
import { subscribeProjects } from "@/lib/db/projects";
import { statusConfig, type Project } from "@/lib/mock-projects";
import { matchScore, LIKELY_MATCH_THRESHOLD } from "@/lib/name-match";
import { gdmsDevicesForCustomer } from "@/lib/gdms-match";
import { withScheme, formatDate, formatPhone } from "@/lib/utils";
import { useAuth } from "@/lib/auth-context";
import { CUSTOMER_BILLING, hasPageOption } from "@/lib/page-options";
import IspLogo from "@/components/unifi/IspLogo";
import {
  findBilledIsp, ISP_PROVIDERS, serviceMonthlyTotal, formatSpeed, type BilledIsp,
} from "@/lib/isp-accounts";
import { canonicalIsp } from "@/lib/isp-match";
import {
  ArrowLeft, RefreshCw, AlertCircle, Building2, Phone, User,
  Smartphone, ListOrdered, Wifi, Router, Pencil, FolderKanban, ArrowUpRight,
  ChevronLeft, ChevronRight, Mail, Network, Images,
  PhoneCall, PhoneIncoming, PhoneOutgoing, PhoneMissed, ArrowLeftRight,
  Mic, Voicemail, DollarSign, Pause, Play,
} from "lucide-react";
import {
  normalizeCdrs, formatDuration, counterparty,
  type RawCdr, type CallRecord,
} from "@/lib/ringlogix-cdr";

interface PortalCustomer {
  id: string;
  parentId: string;
  company: string;
  contact: string;
  email: string;
  phone: string;
  status: string;
  balance: string;
  creditLimit: string;
}

interface Device {
  aor?: string;
  aor_user?: string;
  model?: string;
  mac?: string;
  sub_fullname?: string;
  sub_login?: string;
  expires?: string;
  registration_time?: string;
  nat_wan?: string;
  mode?: string;
  user_agent?: string;
}

/**
 * A provisioned phone, from RingLogix's device inventory (the `mac`
 * object). One row per piece of hardware, with the lines programmed onto
 * it in device1..deviceN.
 *
 * This is what the Devices tab lists now. It used to list SIP endpoints
 * instead, which counts every soft registration and every extension that
 * answers calls without being a phone — one customer's six real phones
 * read as six, but another's 58 read as 193 — and missed hardware that
 * wasn't registered at that moment, which showed two customers as having
 * no devices when they own 24 and 29.
 */
interface InventoryDevice {
  mac?: string;
  model?: string;
  notes?: string;
  domain?: string;
  [line: string]: string | undefined;
}

/** A Grandstream device from GDMS: ATAs, DECT bases, the odd phone. */
interface GdmsRow {
  mac: string;
  name?: string;
  model?: string;
  status?: string;
  siteName?: string;
  privateIp?: string;
  publicIp?: string;
  firmwareVersion?: string;
}

/** A UniFi device from the linked site: gateway, switch, access point. */
interface UnifiRow {
  id: string;
  name?: string;
  mac?: string;
  model?: string;
  shortname?: string;
  productLine?: string;
  status?: string;
  ip?: string;
  version?: string;
}

/** "sip:106@292332" -> "106". Empty slots and "n/a" are not lines. */
function devicesLines(row: InventoryDevice): string[] {
  return Object.entries(row)
    .filter(([k]) => /^device\d+$/.test(k))
    .map(([, v]) => (v ?? "").trim())
    .map((v) => v.match(/^sip:([^@]+)@/)?.[1] ?? "")
    .filter((ext) => ext && ext.toLowerCase() !== "n/a");
}

interface Subscriber {
  user?: string;
  first_name?: string;
  last_name?: string;
  subscriber_login?: string;
  email?: string;
  scope?: string;
  presence?: string;
  account_status?: string;
}

interface DIDNumber {
  matchrule?: string;
  domain_owner?: string;
  plan_description?: string;
}

// The customer's actual owned number lives in "matchrule" (e.g. "sip:18056582233@*")
// — "to_user" is just the call's routing destination (often a short ring-group
// extension like "500", or a different number for call-forwarding), not the DID itself.
function numberFromMatchrule(matchrule?: string): string | null {
  const m = matchrule?.match(/^sip:(\d+)@/);
  return m ? m[1] : null;
}

type GenericRow = Record<string, unknown>;

interface CustomerDetail {
  customer: PortalCustomer;
}

/**
 * "denied" is separate from "error" on purpose: RingLogix refusing this
 * account is not a failed request, and offering a Retry for it sends
 * somebody clicking at a problem only the RingLogix portal can fix.
 */
type ResourceStatus = "loading" | "ok" | "error" | "denied";
interface ResourceState<T> {
  status: ResourceStatus;
  items: T[];
  /** What the provider said, shown when status is "denied". */
  detail?: string;
}

function emptyResource<T>(): ResourceState<T> {
  return { status: "loading", items: [] };
}

/**
 * `pick` is for the routes that answer with an envelope rather than a bare
 * list - recordings and voicemail both carry counts alongside their rows,
 * because "none of the 183 calls we looked at were recorded" is a different
 * thing to say than "no recordings".
 */
async function fetchResource<T>(
  url: string,
  pick?: (json: unknown) => T[],
): Promise<ResourceState<T>> {
  try {
    const res = await fetch(url);
    // Not configured — same as the old server-side fallback, treat as empty rather than an error.
    if (res.status === 503) return { status: "ok", items: [] };
    if (res.status === 403) {
      const why = (await res.json().catch(() => null)) as { error?: string; message?: string } | null;
      if (why?.error === "no_api_access") {
        return { status: "denied", items: [], detail: why.message };
      }
      return { status: "error", items: [] };
    }
    if (!res.ok) return { status: "error", items: [] };
    const json = await res.json();
    if (pick) return { status: "ok", items: pick(json) };
    // NetSapiens returns bare `null` (not `[]`) for some list actions when
    // there are zero results, so a non-array response still needs the fallback.
    const items: T[] = Array.isArray(json) ? json : (json?.data ?? []);
    return { status: "ok", items };
  } catch {
    return { status: "error", items: [] };
  }
}

/**
 * How often the open page asks RingLogix whether anything changed.
 *
 * Thirty seconds, not three: the refresh is per-customer and only touches
 * the tab somebody is actually looking at, so it is five or six requests,
 * and a PBX change a person makes in the RingLogix portal shows up here
 * within half a minute of them saving it. There is no push to subscribe
 * to - the API has no webhooks and no event stream, so polling is the only
 * mechanism available and this is the honest version of "live".
 */
const POLL_MS = 30_000;

/** Adds the cache-bypass the poll needs; see lib/ringlogix-fresh.ts. */
function liveUrl(url: string, fresh: boolean): string {
  return fresh ? `${url}${url.includes("?") ? "&" : "?"}fresh=1` : url;
}

/**
 * A failed poll must not wipe a table that is already on screen.
 *
 * Without this, one timed-out refresh replaces a good list of extensions
 * with "Couldn't load" until the next tick - the page looked broken every
 * time RingLogix was briefly slow, on data that was still perfectly good.
 */
function keepGood<T>(prev: ResourceState<T>, next: ResourceState<T>): ResourceState<T> {
  if (next.status === "ok") return next;
  return prev.status === "ok" ? prev : next;
}

function Field({
  label,
  value,
  copy,
  hint,
  href,
  className = "",
}: {
  label: string;
  value: string;
  copy?: boolean;
  hint?: string;
  /** Renders the value as a link. Ignored when there's no value. */
  href?: string;
  className?: string;
}) {
  return (
    <div className={`min-w-0 ${className}`}>
      <p className="text-[10px] font-semibold text-[#999] uppercase tracking-wider mb-1">{label}</p>
      <div className="flex items-center gap-1.5">
        {href && value ? (
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            className="text-sm font-medium text-[#0070f3] hover:underline truncate"
          >
            {value}
          </a>
        ) : (
          // A long address is truncated to keep the grid aligned, so the
          // whole thing has to be readable on hover.
          <p className="text-sm font-medium text-[#0a0a0a] truncate" data-tip={value || undefined}>
            {value || "-"}
          </p>
        )}
        {copy && value && <CopyButton value={value} label={label} />}
      </div>
      {hint && <p className="text-[10px] text-[#bbb] mt-0.5 truncate">{hint}</p>}
    </div>
  );
}

/**
 * The band that separates one kind of hardware from another, so a list of
 * phones, ATAs and switches reads as three lists rather than one muddle.
 */
function DeviceGroupHeader({
  icon: Icon,
  title,
  count,
  source,
}: {
  icon: React.ElementType;
  title: string;
  count: number;
  source: string;
}) {
  return (
    <div className="flex items-center gap-2.5 px-5 py-3 bg-[#fafafa] border-b border-[#eaeaea] first:border-t-0">
      <Icon className="w-3.5 h-3.5 text-[#666] shrink-0" />
      <p className="text-[11px] font-semibold text-[#0a0a0a] uppercase tracking-wider">{title}</p>
      <span className="text-[11px] font-medium text-[#999] tabular-nums">{count}</span>
      <span className="ml-auto text-[10px] text-[#bbb]">{source}</span>
    </div>
  );
}

function DeviceStatus({ online, label }: { online: boolean; label: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${
        online ? "bg-[#e8fdf0] text-[#17c964]" : "bg-[#f1f1f1] text-[#999]"
      }`}
    >
      {label}
    </span>
  );
}

function currency(n: number) {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

// Static IP config, hand-maintained. UniFi exposes a WAN's address but never
// its mask/gateway/DNS, so a half-filled row is expected — show the gaps as
// blanks rather than hiding the row.
function StaticIpCard({ ips, billedCount }: { ips: StaticIpConfig[]; billedCount: number }) {
  const short = billedCount > 0 && ips.length < billedCount;
  return (
    <div className="bg-white border border-[#eaeaea] rounded-xl mb-6">
      <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-[#eaeaea]">
        <div className="flex items-center gap-2">
          <Network className="w-4 h-4 text-[#0070f3]" />
          <p className="text-sm font-semibold text-[#0a0a0a]">Static IPs</p>
        </div>
        {short && (
          <p className="text-[11px] text-[#b45309]">
            {ips.length} of {billedCount} billed recorded
          </p>
        )}
      </div>

      {ips.length === 0 ? (
        <p className="text-xs text-[#999] px-5 py-6 text-center">
          Billed for {billedCount} static IP{billedCount > 1 ? "s" : ""}, none recorded yet. Add them from Edit.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-140">
            <thead>
              <tr className="border-b border-[#eaeaea]">
                {["IP Address", "Subnet Mask", "Gateway", "DNS", "Circuit"].map((h) => (
                  <th key={h} className="text-left text-[10px] font-semibold text-[#999] uppercase tracking-wider px-5 py-3">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ips.map((s) => (
                <Fragment key={s.id}>
                <tr className={hasSimDetail(s) ? "" : "border-b border-[#f7f7f7] last:border-0"}>
                  <td className="px-5 py-3">
                    <div className="flex items-center gap-1.5">
                      <span className="text-sm font-mono font-medium text-[#0a0a0a]">{s.ip || "-"}</span>
                      {s.ip && <CopyButton value={s.ip} label="IP address" />}
                    </div>
                    {s.notes && <p className="text-[10px] text-[#bbb] mt-0.5">{s.notes}</p>}
                  </td>
                  <td className="px-5 py-3 text-sm font-mono text-[#666]">{s.subnetMask || "-"}</td>
                  <td className="px-5 py-3 text-sm font-mono text-[#666]">{s.gateway || "-"}</td>
                  <td className="px-5 py-3 text-sm font-mono text-[#666]">
                    {[s.dnsPrimary, s.dnsSecondary].filter(Boolean).join(", ") || "-"}
                  </td>
                  <td className="px-5 py-3 text-sm text-[#666]">{s.label || "-"}</td>
                </tr>
                {/* Fixed wireless: the SIM is the circuit. Shown under the
                    address rather than in columns of its own, which would
                    be empty on every wired row. */}
                {hasSimDetail(s) && (
                  <tr className="border-b border-[#f7f7f7] last:border-0">
                    <td colSpan={5} className="px-5 pb-3">
                      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-lg bg-[#fafafa] px-3 py-2">
                        {[
                          { label: "Carrier", value: s.carrier, mono: false, copy: false },
                          { label: "APN", value: s.apn, mono: true, copy: true },
                          { label: "Phone", value: s.phone ? formatPhone(s.phone) : "", mono: true, copy: true },
                          { label: "ICCID", value: s.iccid, mono: true, copy: true },
                          { label: "IMEI", value: s.imei, mono: true, copy: true },
                        ]
                          .filter((f) => f.value)
                          .map((f) => (
                            <div key={f.label} className="flex items-center gap-1.5">
                              <span className="text-[10px] font-semibold uppercase tracking-wider text-[#999]">{f.label}</span>
                              <span className={`text-xs text-[#444] ${f.mono ? "font-mono" : ""}`}>{f.value}</span>
                              {f.copy && <CopyButton value={f.value} label={f.label} />}
                            </div>
                          ))}
                      </div>
                    </td>
                  </tr>
                )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// What we're billed for this customer's circuits, straight off the upstream
// provider's latest invoice (lib/isp-accounts.ts). Rates here are wholesale —
// what Atlantis pays — not what the customer is charged.
function BilledIspCard({ billed }: { billed: BilledIsp }) {
  return (
    <div className="bg-white border border-[#eaeaea] rounded-xl mb-6">
      <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-[#eaeaea]">
        <div className="flex items-center gap-2">
          <Wifi className="w-4 h-4 text-[#0070f3]" />
          <p className="text-sm font-semibold text-[#0a0a0a]">Internet Service</p>
        </div>
        <p className="text-[11px] text-[#999] truncate">Billed as “{billed.customer}”</p>
      </div>

      {billed.services.map((s, i) => {
        const provider = ISP_PROVIDERS[s.provider];
        const speed = formatSpeed(s);
        return (
          <div
            key={`${s.provider}-${s.role}-${i}`}
            className="flex items-start justify-between gap-4 px-5 py-4 border-b border-[#f2f2f2] last:border-0"
          >
            <div className="flex items-start gap-3 min-w-0">
              <IspLogo ispName={provider.name} size={28} />
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <p className="text-sm font-medium text-[#0a0a0a]">{provider.name}</p>
                  <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium ${
                    s.role === "backup" ? "bg-[#fff8e6] text-[#b45309]" : "bg-[#e8f2ff] text-[#0070f3]"
                  }`}>
                    {s.role === "backup" ? "Backup" : "Primary"}
                  </span>
                </div>
                <p className="text-xs text-[#666] mt-1">{[speed, s.plan].filter(Boolean).join(" · ")}</p>
                {s.address && <p className="text-[11px] text-[#999] mt-0.5">{s.address}</p>}
                {s.note && <p className="text-[11px] text-[#bbb] mt-0.5">{s.note}</p>}
              </div>
            </div>

            <div className="text-right shrink-0">
              <p className="text-sm font-semibold text-[#0a0a0a]">
                {currency(serviceMonthlyTotal(s))}
                <span className="text-[11px] font-normal text-[#999]">/mo</span>
              </p>
              <p className="text-[10px] text-[#999] mt-0.5">our cost</p>
              <p className="text-[11px] text-[#666] mt-1.5">
                {s.staticIps > 0
                  ? `${s.staticIps} static IP${s.staticIps > 1 ? "s" : ""} @ ${currency(s.staticIpRate)}`
                  : "No static IPs"}
              </p>
              <p className="text-[10px] text-[#bbb] mt-0.5">
                Invoice #{provider.invoice.number} · {provider.invoice.servicePeriod}
              </p>
            </div>
          </div>
        );
      })}
    </div>
  );
}

interface ContactCardData {
  id: string;
  name: string;
  designation: string;
  email: string;
  phone: string;
}

function ContactCarousel({ contacts, mainContactId }: { contacts: ContactCardData[]; mainContactId: string }) {
  const initialIndex = Math.max(contacts.findIndex((c) => c.id === mainContactId), 0);
  const [index, setIndex] = useState(initialIndex);
  const current = contacts[index] ?? contacts[0];

  return (
    <div className="border border-[#eaeaea] rounded-xl p-4 bg-[#fafafa] w-full max-w-xs flex flex-col">
      <div className="flex items-center justify-between mb-3">
        <p className="text-[10px] font-semibold text-[#999] uppercase tracking-wider">
          Contact{contacts.length > 1 ? ` (${index + 1}/${contacts.length})` : ""}
        </p>
        {contacts.length > 1 && (
          <div className="flex items-center gap-1">
            <button
              onClick={() => setIndex((i) => (i - 1 + contacts.length) % contacts.length)}
              className="p-1 rounded-md text-[#999] hover:bg-[#eee] hover:text-[#0a0a0a] transition-colors"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => setIndex((i) => (i + 1) % contacts.length)}
              className="p-1 rounded-md text-[#999] hover:bg-[#eee] hover:text-[#0a0a0a] transition-colors"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      <div className="flex-1">
        <div className="flex items-center gap-2 mb-1">
          <p className="text-sm font-semibold text-[#0a0a0a] truncate">{current.name || "-"}</p>
          {current.id === mainContactId && (
            <span className="shrink-0 text-[9px] font-semibold text-[#0070f3] bg-[#e8f2ff] px-1.5 py-0.5 rounded-full uppercase tracking-wide">Main</span>
          )}
        </div>
        {current.designation && <p className="text-xs text-[#999] mb-3">{current.designation}</p>}

        <div className="space-y-1.5 mt-3">
          <div className="flex items-center gap-1.5 text-xs text-[#666]">
            <Phone className="w-3 h-3 shrink-0" />
            <span className="truncate">{current.phone ? formatPhone(current.phone) : "-"}</span>
            {current.phone && <CopyButton value={current.phone} label="phone" />}
          </div>
          <div className="flex items-center gap-1.5 text-xs text-[#666]">
            <Mail className="w-3 h-3 shrink-0" />
            <span className="truncate">{current.email || "-"}</span>
            {current.email && <CopyButton value={current.email} label="email" />}
          </div>
        </div>
      </div>

      {contacts.length > 1 && (
        <div className="flex items-center justify-center gap-1.5 mt-3 pt-3 border-t border-[#f0f0f0]">
          {contacts.map((c, i) => (
            <button
              key={c.id}
              onClick={() => setIndex(i)}
              className={`w-1.5 h-1.5 rounded-full transition-colors ${i === index ? "bg-[#0070f3]" : "bg-[#ddd] hover:bg-[#bbb]"}`}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Says out loud what the page is doing, because "live" is a promise and a
 * silent one is worth nothing: if RingLogix is unreachable the label stops
 * counting from a recent time and the staleness becomes visible instead of
 * the table quietly ageing.
 *
 * The pause is here for the same reason - somebody reading a long call list
 * does not want it reordering underneath them mid-scroll.
 */
function LiveIndicator({
  live, refreshing, agoSec, onToggle, onRefresh,
}: {
  live: boolean;
  refreshing: boolean;
  agoSec: number;
  onToggle: () => void;
  onRefresh: () => void;
}) {
  const ago =
    agoSec < 5 ? "just now" :
    agoSec < 60 ? `${agoSec}s ago` :
    agoSec < 3600 ? `${Math.floor(agoSec / 60)}m ago` :
    `${Math.floor(agoSec / 3600)}h ago`;
  // Over two minutes behind means at least four missed ticks: something is
  // wrong, and the label should stop looking reassuring.
  const stale = live && agoSec > 120;
  return (
    <div className="flex items-center gap-1 border border-[#eaeaea] rounded-lg pl-2.5 pr-1 py-1">
      <span
        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
          refreshing ? "bg-[#0070f3] animate-pulse" : live ? "bg-[#0070f3]" : "bg-[#ccc]"
        }`}
      />
      <span className={`text-xs whitespace-nowrap ${stale ? "text-[#b91c1c]" : "text-[#666]"}`}>
        {live ? (stale ? `Last update ${ago}` : `Live · ${ago}`) : `Paused · ${ago}`}
      </span>
      <button
        onClick={onRefresh}
        title="Refresh now"
        className="p-1.5 rounded-md text-[#666] hover:bg-[#fafafa] hover:text-[#0a0a0a] transition-colors"
      >
        <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
      </button>
      <button
        onClick={onToggle}
        title={live ? "Pause live updates" : "Resume live updates"}
        className="p-1.5 rounded-md text-[#666] hover:bg-[#fafafa] hover:text-[#0a0a0a] transition-colors"
      >
        {live ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
      </button>
    </div>
  );
}

/** The arrow that says what kind of call a row was. */
function DirectionIcon({ call }: { call: CallRecord }) {
  if (call.missed) return <PhoneMissed className="w-3.5 h-3.5 text-[#b91c1c]" />;
  if (call.voicemail) return <Voicemail className="w-3.5 h-3.5 text-[#92400e]" />;
  if (call.direction === "inbound") return <PhoneIncoming className="w-3.5 h-3.5 text-[#15803d]" />;
  if (call.direction === "outbound") return <PhoneOutgoing className="w-3.5 h-3.5 text-[#0070f3]" />;
  return <ArrowLeftRight className="w-3.5 h-3.5 text-[#999]" />;
}

function callWhen(ms: number): string {
  if (!ms) return "-";
  return new Date(ms).toLocaleString(undefined, {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });
}

type ViewState = "loading" | "unconfigured" | "error" | "notfound" | "ok";

const TABS = [
  { key: "numbers", label: "Numbers", icon: Phone },
  { key: "extensions", label: "Extensions", icon: User },
  { key: "queues", label: "Call Queues", icon: ListOrdered },
  { key: "calls", label: "Call History", icon: PhoneCall },
  { key: "recordings", label: "Recordings", icon: Mic },
  { key: "voicemail", label: "Voicemail", icon: Voicemail },
  { key: "billing", label: "Billing", icon: DollarSign },
  { key: "devices", label: "Devices", icon: Smartphone },
  { key: "unifi", label: "Network", icon: Wifi },
  { key: "files", label: "Documentation", icon: Images },
] as const;
type TabKey = (typeof TABS)[number]["key"];

/**
 * Tabs that cost real money to open, so they are not loaded until somebody
 * asks for them.
 *
 * Call history is one request. Recordings is a hundred-odd: there is no
 * endpoint that lists a domain's recordings, so the route walks recent
 * calls and asks about each one. Voicemail is one request per extension,
 * because the UC Inbox refuses the `user=*` wildcard. Firing all of that
 * on every customer page view would make opening a customer take half a
 * minute and hammer the PBX for tabs nobody opened.
 */
const HEAVY: Partial<Record<TabKey, "calls" | "recordings" | "voicemail">> = {
  calls: "calls",
  recordings: "recordings",
  voicemail: "voicemail",
  // Billing shows usage totals worked out from the call records, so it
  // needs the same fetch the Call History tab does.
  billing: "calls",
};

/**
 * How often each expensive tab may be re-polled, measured.
 *
 * Call history is a single request and keeps the thirty-second beat.
 * Voicemail is one request per extension - twelve for a mid-size customer -
 * so it goes on a slower beat. Recordings is the outlier: there is no
 * endpoint that lists a domain's recordings, so the route walks a week of
 * calls and asks about each one, which took 42 seconds and 194 lookups for
 * a busy customer on this account. Polled on the normal beat it would
 * overlap itself and keep that customer's PBX permanently busy for a table
 * nobody is watching change second to second.
 */
const HEAVY_MIN_MS: Record<string, number> = {
  calls: 0,
  voicemail: 120_000,
  recordings: 600_000,
};

/** One recorded call, as /api/ringlogix/recordings/recent returns it. */
interface RecordingRow {
  call: CallRecord;
  recording: {
    callId: string;
    status: string;
    seconds: number;
    startedAt: string;
    endedAt: string;
    playUrl: string;
  };
}

/** One message, as /api/ringlogix/voicemail returns it. */
interface VoicemailRow {
  id: string;
  mailbox: string;
  mailboxName: string;
  fromName: string;
  fromNumber: string;
  seconds: number;
  recordedAt: string;
  timeZone: string;
  bytesLabel: string;
  transcription: string;
  forwarded: boolean;
  playUrl: string;
}

function isOpenStatus(status: string) {
  return status.toLowerCase() === "open";
}


function SectionPending({
  status,
  detail,
  onRetry,
}: {
  status: "loading" | "error" | "denied";
  detail?: string;
  onRetry: () => void;
}) {
  if (status === "loading") {
    return (
      <div className="flex items-center justify-center gap-2 py-10 text-sm text-[#999]">
        <RefreshCw className="w-4 h-4 animate-spin" />
        Loading…
      </div>
    );
  }
  // No Retry here: the answer will be the same until the API user's scope
  // is put back, and a button that cannot work is worse than none.
  if (status === "denied") {
    return (
      <div className="py-10 text-center px-6">
        <AlertCircle className="w-5 h-5 text-[#f5a524] mx-auto mb-2" />
        <p className="text-sm font-medium text-[#0a0a0a] mb-1">RingLogix won&apos;t let us read this</p>
        <p className="text-xs text-[#999] max-w-sm mx-auto leading-relaxed">
          {detail ?? "The API user's permissions were refused."}{" "}
          Nothing here is wrong with the customer — the API user&apos;s scope has to be fixed in
          the RingLogix portal.
        </p>
      </div>
    );
  }
  return (
    <div className="py-10 text-center">
      <p className="text-sm text-[#f31260] mb-2">Failed to load.</p>
      <button onClick={onRetry} className="text-xs text-[#0070f3] hover:underline">Retry</button>
    </div>
  );
}

function GenericTable({ rows, emptyLabel }: { rows: GenericRow[]; emptyLabel: string }) {
  if (rows.length === 0) {
    return <p className="text-sm text-[#999] px-5 py-6 text-center">{emptyLabel}</p>;
  }
  const columns = Object.keys(rows[0]).slice(0, 6);
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-140">
        <thead>
          <tr className="border-b border-[#eaeaea]">
            {columns.map((col) => (
              <th key={col} className="text-left text-[10px] font-semibold text-[#999] uppercase tracking-wider px-5 py-3">
                {col.replace(/_/g, " ")}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className="border-b border-[#f7f7f7] last:border-0 hover:bg-[#fafafa] transition-colors">
              {columns.map((col) => (
                <td key={col} className="px-5 py-3 text-sm text-[#666]">{String(row[col] ?? "-")}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function CustomerDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { authUser } = useAuth();
  // What the account owes, its credit limit, and what Atlantis pays
  // upstream for the circuits: granted per person on top of the page
  // itself, so somebody can work a customer without seeing their money.
  // See lib/page-options.ts.
  const canSeeBilling = hasPageOption(CUSTOMER_BILLING, authUser);
  const [state, setState] = useState<ViewState>("loading");
  const [data, setData] = useState<CustomerDetail | null>(null);
  // The customers list page's cache: this customer, so the overview can
  // render before the detail fetch lands, and all the others, for deciding
  // which company a GDMS site name belongs to.
  const [allCustomers, setAllCustomers] = useState<PortalCustomer[]>([]);
  const [error, setError] = useState("");
  const [activeTab, setActiveTab] = useState<TabKey>("numbers");
  // For the count on the tab and the export. The tab itself fetches again
  // when it opens, because only then are the links worth signing.
  const files = useCustomerFileSummary(id);
  const [overlay, setOverlay] = useState<CustomerProfileOverlay | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [wanIps, setWanIps] = useState<string[]>([]);
  const [devicesRes, setDevicesRes] = useState<ResourceState<Device>>(emptyResource);
  // The hardware. devicesRes is the registration side, kept because it's
  // what says whether a given phone is online right now.
  const [inventoryRes, setInventoryRes] = useState<ResourceState<InventoryDevice>>(emptyResource);
  // The other two places a customer's hardware lives. Both are optional:
  // plenty of customers have phones and nothing else.
  const [gdmsRes, setGdmsRes] = useState<ResourceState<GdmsRow>>(emptyResource);
  const [unifiDevicesRes, setUnifiDevicesRes] = useState<ResourceState<UnifiRow>>(emptyResource);
  const [subscribersRes, setSubscribersRes] = useState<ResourceState<Subscriber>>(emptyResource);
  const [phoneNumbersRes, setPhoneNumbersRes] = useState<ResourceState<DIDNumber>>(emptyResource);
  const [queuesRes, setQueuesRes] = useState<ResourceState<GenericRow>>(emptyResource);
  const [callsRes, setCallsRes] = useState<ResourceState<RawCdr>>(emptyResource);
  const [recordingsRes, setRecordingsRes] = useState<ResourceState<RecordingRow>>(emptyResource);
  const [recordingScan, setRecordingScan] = useState<{ scanned: number; asked: number } | null>(null);
  const [voicemailRes, setVoicemailRes] = useState<ResourceState<VoicemailRow>>(emptyResource);

  // --- live refresh ---
  // `live` is the switch, `pollNonce` is the heartbeat and `refreshedAt` is
  // what the "updated Ns ago" label counts from. `clock` exists only to make
  // that label tick without re-fetching anything.
  const [live, setLive] = useState(true);
  const [pollNonce, setPollNonce] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshedAt, setRefreshedAt] = useState<number>(() => Date.now());
  const [clock, setClock] = useState<number>(() => Date.now());
  // Which expensive tabs have been asked for. A ref, not state: two renders
  // in the same tick would both see a stale `false` and fire the fetch twice.
  const heavyAsked = useRef<Partial<Record<string, boolean>>>({});
  // When each one last answered, for HEAVY_MIN_MS.
  const heavyAt = useRef<Record<string, number>>({});
  // A tick that arrives while the previous one is still running is dropped
  // rather than queued. Recordings can run longer than the poll interval,
  // and stacking those would turn a slow tab into a self-inflicted flood.
  const inFlight = useRef(false);

  async function load() {
    setState("loading");
    try {
      const res = await fetch(`/api/ringlogix/customers/${id}`);
      if (res.status === 503) { setState("unconfigured"); return; }
      if (res.status === 404) { setState("notfound"); return; }
      if (!res.ok) { const d = await res.json(); throw new Error(d.error); }
      const json: CustomerDetail = await res.json();
      setData(json);
      setState("ok");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
      setState("error");
    }
  }

  // Each tab's data comes from its own endpoint and loads independently — a
  // slow one (e.g. call queues) no longer blocks the others from rendering.
  function loadSections() {
    setDevicesRes({ status: "loading", items: [] });
    setInventoryRes({ status: "loading", items: [] });
    setSubscribersRes({ status: "loading", items: [] });
    setPhoneNumbersRes({ status: "loading", items: [] });
    setQueuesRes({ status: "loading", items: [] });
    fetchResource<Device>(`/api/ringlogix/devices?domain=${id}`).then(setDevicesRes);
    fetchResource<InventoryDevice>(`/api/ringlogix/device-inventory?domain=${id}`).then(setInventoryRes);
    // GDMS has no customer id of its own; its devices carry a site name,
    // which is matched against the company below the same way the UniFi
    // site suggestion works.
    fetchResource<GdmsRow>("/api/gdms/devices").then(setGdmsRes);
    // UniFi devices hang off the site this customer is linked to, so there
    // are two hops: the link, then that site's devices.
    getUnifiLink(id)
      .then(async (link) => {
        if (!link?.siteId) {
          setUnifiDevicesRes({ status: "ok", items: [] });
          return;
        }
        setUnifiDevicesRes(await fetchResource<UnifiRow>(`/api/unifi/devices?siteId=${link.siteId}`));
      })
      .catch(() => setUnifiDevicesRes({ status: "error", items: [] }));
    fetchResource<Subscriber>(`/api/ringlogix/subscribers?domain=${id}`).then(setSubscribersRes);
    fetchResource<DIDNumber>(`/api/ringlogix/dids?domain=${id}`).then(setPhoneNumbersRes);
    fetchResource<GenericRow>(`/api/ringlogix/queues?domain=${id}`).then(setQueuesRes);
  }

  /**
   * The cheap per-domain lists, re-fetched in place.
   *
   * Deliberately not `loadSections`: that flips every table to "Loading"
   * first, which is right when you arrive on the page and wrong every
   * thirty seconds afterwards - the tables would blink on each tick.
   */
  const refreshCheap = useCallback(async (fresh: boolean) => {
    const [dev, inv, subs, dids, qs] = await Promise.all([
      fetchResource<Device>(liveUrl(`/api/ringlogix/devices?domain=${id}`, fresh)),
      fetchResource<InventoryDevice>(liveUrl(`/api/ringlogix/device-inventory?domain=${id}`, fresh)),
      fetchResource<Subscriber>(liveUrl(`/api/ringlogix/subscribers?domain=${id}`, fresh)),
      fetchResource<DIDNumber>(liveUrl(`/api/ringlogix/dids?domain=${id}`, fresh)),
      fetchResource<GenericRow>(liveUrl(`/api/ringlogix/queues?domain=${id}`, fresh)),
    ]);
    setDevicesRes((p) => keepGood(p, dev));
    setInventoryRes((p) => keepGood(p, inv));
    setSubscribersRes((p) => keepGood(p, subs));
    setPhoneNumbersRes((p) => keepGood(p, dids));
    setQueuesRes((p) => keepGood(p, qs));
  }, [id]);

  /** One of the three expensive tabs. `blank` is for a first load or a retry. */
  const refreshHeavy = useCallback(
    async (which: "calls" | "recordings" | "voicemail", fresh: boolean, blank: boolean) => {
      if (which === "calls") {
        if (blank) setCallsRes({ status: "loading", items: [] });
        const got = await fetchResource<RawCdr>(
          liveUrl(`/api/ringlogix/cdr?domain=${id}&limit=300`, fresh),
        );
        setCallsRes((p) => keepGood(p, got));
        return;
      }
      if (which === "recordings") {
        if (blank) setRecordingsRes({ status: "loading", items: [] });
        let scan: { scanned: number; asked: number } | null = null;
        const got = await fetchResource<RecordingRow>(
          liveUrl(`/api/ringlogix/recordings/recent?domain=${id}&days=7`, fresh),
          (json) => {
            const j = json as { items?: RecordingRow[]; callsScanned?: number; callsAsked?: number };
            scan = { scanned: j.callsScanned ?? 0, asked: j.callsAsked ?? 0 };
            return j.items ?? [];
          },
        );
        setRecordingsRes((p) => keepGood(p, got));
        if (scan) setRecordingScan(scan);
        return;
      }
      if (blank) setVoicemailRes({ status: "loading", items: [] });
      const got = await fetchResource<VoicemailRow>(
        liveUrl(`/api/ringlogix/voicemail?domain=${id}`, fresh),
        (json) => (json as { voicemails?: VoicemailRow[] }).voicemails ?? [],
      );
      setVoicemailRes((p) => keepGood(p, got));
    },
    [id],
  );

  useEffect(() => {
    // The customers list page caches its full fetch to localStorage — reuse it so
    // the overview renders instantly instead of blocking on devices/subscribers/etc.
    try {
      const raw = localStorage.getItem("sc:customers");
      if (raw) setAllCustomers(JSON.parse(raw) as PortalCustomer[]);
    } catch {}
    load();
    loadSections();
    // A different customer: nothing expensive has been asked for yet.
    heavyAsked.current = {};
    heavyAt.current = {};
    getCustomerProfile(id).then(setOverlay).catch((err) => {
      const message = err instanceof Error ? err.message : (err?.message ?? String(err));
      console.error(`[CustomerDetailPage] Failed to load profile overlay: ${message}`);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useEffect(() => {
    return subscribeProjects(setProjects);
  }, []);

  // --- live refresh ---------------------------------------------------
  //
  // RingLogix has no webhooks and no event stream: there is nothing to
  // subscribe to, so staying current means asking again. These four
  // effects are the whole mechanism - a heartbeat, a wake-up when the tab
  // comes back to the front, a lazy first load for the expensive tabs,
  // and the fetch itself.

  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => setPollNonce((n) => n + 1), POLL_MS);
    return () => clearInterval(timer);
  }, [live]);

  // Just the "updated 12s ago" label. Separate from the poll on purpose:
  // a second hand must not cost a request.
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  // A laptop that was asleep, or a tab left in the background, can be many
  // minutes behind. Catch up the moment somebody looks at it again rather
  // than showing stale numbers until the next tick.
  useEffect(() => {
    function wake() {
      if (document.visibilityState === "visible") setPollNonce((n) => n + 1);
    }
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    return () => {
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
    };
  }, []);

  // First visit to an expensive tab.
  useEffect(() => {
    const which = HEAVY[activeTab];
    if (!which || heavyAsked.current[which]) return;
    heavyAsked.current[which] = true;
    let cancelled = false;
    (async () => {
      await refreshHeavy(which, false, true);
      heavyAt.current[which] = Date.now();
      if (!cancelled) setRefreshedAt(Date.now());
    })();
    return () => { cancelled = true; };
  }, [activeTab, refreshHeavy]);

  // The poll. Skips tick zero, because the mount load has just fetched all
  // of this and doing it twice on arrival would double the cost of opening
  // a customer. Only the tab in front of somebody is refreshed - polling a
  // recordings walk nobody is looking at is a hundred requests a minute
  // spent on an invisible table.
  useEffect(() => {
    if (pollNonce === 0) return;
    if (inFlight.current) return;
    inFlight.current = true;
    let cancelled = false;
    (async () => {
      setRefreshing(true);
      const which = HEAVY[activeTab];
      // Loaded already, and not refreshed more recently than its own beat
      // allows. An untouched tab is never polled at all.
      const due =
        which !== undefined &&
        heavyAsked.current[which] === true &&
        Date.now() - (heavyAt.current[which] ?? 0) >= (HEAVY_MIN_MS[which] ?? 0);
      try {
        await Promise.all([
          refreshCheap(true),
          due && which ? refreshHeavy(which, true, false) : Promise.resolve(),
        ]);
        if (due && which) heavyAt.current[which] = Date.now();
        if (!cancelled) setRefreshedAt(Date.now());
      } finally {
        inFlight.current = false;
        if (!cancelled) setRefreshing(false);
      }
    })();
    return () => { cancelled = true; };
    // Driven by the heartbeat alone: adding activeTab here would turn every
    // tab click into an extra round of requests.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pollNonce]);

  // WAN addresses off the linked UniFi site, offered as prefill for the static
  // IP editor. Read from the sites payload DataPreloader already caches, so
  // this costs one cheap Supabase lookup and no extra UniFi call.
  useEffect(() => {
    let cancelled = false;
    getUnifiLink(id)
      .then((link) => {
        if (cancelled || !link) return;
        const raw = localStorage.getItem("sc:sites");
        if (!raw) return;
        const sites = JSON.parse(raw) as Array<{
          siteId: string;
          wanIp?: string;
          wans?: Array<{ ipv4?: string }>;
        }>;
        const site = sites.find((s) => s.siteId === link.siteId);
        if (!site) return;
        const ips = (site.wans ?? []).map((w) => w.ipv4).filter((v): v is string => Boolean(v));
        setWanIps(ips.length > 0 ? ips : site.wanIp ? [site.wanIp] : []);
      })
      .catch(() => {}); // prefill is a convenience — never block the page on it
    return () => { cancelled = true; };
  }, [id]);

  /** Retry for the expensive tabs; always bypasses the cache. */
  function retryHeavy(which: "calls" | "recordings" | "voicemail") {
    heavyAsked.current[which] = true;
    void refreshHeavy(which, true, true).then(() => {
      heavyAt.current[which] = Date.now();
    });
  }

  /**
   * Whatever tab is open: that's the table somebody is looking at, and the
   * one they mean when they ask for it as a spreadsheet.
   */
  function exportData() {
    const base = `${customer?.company ?? "customer"}-${activeTab}`;
    if (activeTab === "numbers") {
      return {
        filename: base,
        title: `${customer?.company ?? "Customer"} — Phone Numbers`,
        headers: ["Number", "Description"],
        rows: phoneNumbers.map((p) => {
          const number = numberFromMatchrule(p.matchrule);
          return [number ? formatPhone(number) : "", p.plan_description ?? ""];
        }),
      };
    }
    if (activeTab === "extensions") {
      return {
        filename: base,
        title: `${customer?.company ?? "Customer"} — Extensions`,
        headers: ["Ext", "Name", "Login", "Email", "Scope", "Status"],
        rows: subscribers.map((sub) => [
          sub.user ?? "", [sub.first_name, sub.last_name].filter(Boolean).join(" "),
          sub.subscriber_login ?? "", sub.email ?? "",
          sub.scope ?? "", sub.account_status ?? "",
        ]),
      };
    }
    if (activeTab === "queues") {
      const keys = queues.length > 0 ? Object.keys(queues[0]).slice(0, 6) : [];
      return {
        filename: base,
        title: `${customer?.company ?? "Customer"} — Call Queues`,
        headers: keys,
        rows: queues.map((q) => keys.map((k) => String(q[k] ?? ""))),
      };
    }
    if (activeTab === "calls") {
      return {
        filename: base,
        title: `${customer?.company ?? "Customer"} — Call History`,
        headers: ["When", "Direction", "From", "To", "Extension", "Duration", "Talk time", "Result"],
        rows: calls.map((c) => [
          c.startedAt ? new Date(c.startedAt).toISOString() : "",
          c.direction,
          c.fromName ? `${formatPhone(c.fromNumber)} (${c.fromName})` : formatPhone(c.fromNumber),
          formatPhone(c.toNumber), c.extension,
          formatDuration(c.durationSec), formatDuration(c.talkSec),
          c.missed ? "Missed" : c.voicemail ? "Voicemail" : c.answered ? "Answered" : "Not answered",
        ]),
      };
    }
    if (activeTab === "recordings") {
      return {
        filename: base,
        title: `${customer?.company ?? "Customer"} — Call Recordings`,
        headers: ["Recorded", "From", "To", "Extension", "Length", "Status"],
        rows: recordings.map(({ call, recording }) => [
          recording.startedAt, formatPhone(call.fromNumber), formatPhone(call.toNumber),
          call.extension, formatDuration(recording.seconds), recording.status,
        ]),
      };
    }
    if (activeTab === "voicemail") {
      return {
        filename: base,
        title: `${customer?.company ?? "Customer"} — Voicemail`,
        headers: ["Received", "Mailbox", "For", "From", "Caller", "Length", "Size", "Transcription"],
        rows: voicemails.map((v) => [
          v.recordedAt, v.mailbox, v.mailboxName, formatPhone(v.fromNumber), v.fromName,
          formatDuration(v.seconds), v.bytesLabel, v.transcription,
        ]),
      };
    }
    if (activeTab === "billing") {
      return {
        filename: base,
        title: `${customer?.company ?? "Customer"} — Billing`,
        headers: ["Field", "Value"],
        rows: canSeeBilling
          ? [
              ["Account status", customer?.status ?? ""],
              ["Balance", customer?.balance ?? ""],
              ["Credit limit", customer?.creditLimit ?? ""],
              ["Calls (records held)", String(usage.total)],
              ["Answered", String(usage.answered)],
              ["Missed", String(usage.missed)],
              ["Talk time", formatDuration(usage.talk)],
            ]
          : [],
      };
    }
    if (activeTab === "devices") {
      return {
        filename: base,
        title: `${customer?.company ?? "Customer"} — Devices`,
        headers: ["Source", "Device", "Model", "Identifier", "Extensions / IP", "Status", "Notes"],
        rows: [
          ...inventory.map((d) => [
            "RingLogix", d.mac ? d.mac.toUpperCase() : "", d.model ?? "", d.mac ?? "",
            devicesLines(d).join(" "),
            registrationByMac.get((d.mac ?? "").toLowerCase())?.mode === "registered_endpoint"
              ? "Registered" : "Not registered",
            d.notes ?? "",
          ]),
          ...gdmsDevices.map((d) => [
            "GDMS", d.name ?? "", d.model ?? "", d.mac ?? "", d.privateIp ?? d.publicIp ?? "",
            d.status ?? "", d.firmwareVersion ?? "",
          ]),
          ...unifiDevices.map((d) => [
            "UniFi", d.name ?? d.shortname ?? "", d.model ?? d.shortname ?? "", d.mac ?? "",
            d.ip ?? "", d.status ?? "", d.version ?? "",
          ]),
        ],
      };
    }
    if (activeTab === "files") {
      // The tab's own list rather than the pictures, which no spreadsheet
      // can hold: what is on file for this customer, and who put it there.
      return {
        filename: base,
        title: `${customer?.company ?? "Customer"} — Documentation`,
        headers: ["Name", "File", "Kind", "Size", "Added by", "Added", "Notes"],
        rows: files.files.map((f) => [
          f.title || f.name, f.name, f.kind, formatFileSize(f.size),
          f.uploadedByName ?? "", formatDate(f.createdAt), f.caption,
        ]),
      };
    }
    return {
      filename: base,
      title: `${customer?.company ?? "Customer"} — Network`,
      headers: ["Device", "Model", "IP Address", "Firmware", "Status"],
      rows: unifiDevices.map((d) => [
        d.name ?? d.shortname ?? "", d.model ?? "", d.ip ?? "", d.version ?? "", d.status ?? "",
      ]),
    };
  }

  const backAction = (
    <Link
      href="/customers"
      className="flex items-center gap-2 border border-[#eaeaea] text-sm font-medium text-[#444] px-3 py-2 rounded-lg hover:bg-[#fafafa] hover:text-[#0a0a0a] transition-colors"
    >
      <ArrowLeft className="w-3.5 h-3.5" />
      Back to Customers
    </Link>
  );

  // Only the cached (or freshly fetched) customer record is needed to render
  // the header/overview — fall back to a full-page state when we have neither.
  const customer = data?.customer ?? allCustomers.find((c) => c.id === id) ?? null;

  if (!customer) {
    if (state === "loading") {
      return (
        <div>
          <Header title="Customer" subtitle={id} actions={backAction} />
          <div className="flex items-center justify-center py-32 text-sm text-[#999]">
            <RefreshCw className="w-4 h-4 animate-spin mr-2" />
            Loading customer…
          </div>
        </div>
      );
    }

    return (
      <div>
        <Header title="Customer" subtitle={id} actions={backAction} />
        <div className="bg-white border border-[#eaeaea] rounded-xl p-12 text-center">
          <AlertCircle className="w-6 h-6 text-[#f5a524] mx-auto mb-3" />
          <p className="text-sm font-medium text-[#0a0a0a] mb-1">
            {state === "unconfigured" && "Portal login not configured"}
            {state === "notfound" && "Customer not found"}
            {state === "error" && "Failed to load"}
          </p>
          {state === "error" && <p className="text-xs text-[#999] mb-4">{error}</p>}
          <button onClick={load} className="text-xs text-[#0070f3] hover:underline">Retry</button>
        </div>
      </div>
    );
  }

  const open = isOpenStatus(customer.status);
  const devices = devicesRes.items;
  const inventory = inventoryRes.items;
  // Registrations by MAC, so a row of hardware can say whether it's online.
  const registrationByMac = new Map(
    devices.filter((d) => d.mac).map((d) => [d.mac!.toLowerCase(), d] as const),
  );
  // Registrations with no hardware behind them: softphones, apps, and the
  // extensions that answer calls without being a phone. Worth a line
  // rather than padding the device list with them, which is what the tab
  // used to do.
  const unprovisioned = devices.filter((d) => !d.mac || !inventory.some((i) => i.mac?.toLowerCase() === d.mac?.toLowerCase()));

  // GDMS keys its devices by a site name somebody typed, so which customer
  // they belong to is a name match — a strict one, and one made against
  // every company at once, or a site that reads like two of them lands on
  // both. See lib/gdms-match.
  const gdmsDevices = gdmsDevicesForCustomer(gdmsRes.items, customer, allCustomers);
  const unifiDevices = unifiDevicesRes.items;
  // One number for "how much hardware is at this customer".
  const hardwareCount = inventory.length + gdmsDevices.length + unifiDevices.length;
  // The three sources answer separately, so the tab shows what has arrived
  // instead of waiting on the slowest or vanishing with the one that
  // failed: Del Mar Seafoods' phone inventory comes back 401 from
  // RingLogix while its Grandstream and UniFi kit load fine.
  const hardwareSources = [inventoryRes, gdmsRes, unifiDevicesRes];
  const hardwareLoading = hardwareSources.some((r) => r.status === "loading");
  // A refused source is a missing source as far as this tab is concerned:
  // it still shows whatever did arrive, and says below which one is absent.
  const hardwareMissing = hardwareSources.filter((r) => r.status === "error" || r.status === "denied");
  const hardwareFailed = hardwareMissing.length === hardwareSources.length;
  // Shown instead of "couldn't reach", since reaching it was never the
  // problem and a Retry won't change the answer.
  const hardwareDenied = hardwareSources.find((r) => r.status === "denied")?.detail;
  const subscribers = subscribersRes.items;
  const queues = queuesRes.items;
  const recordings = recordingsRes.items;
  const voicemails = voicemailRes.items;

  // cdr2 answers in the PBX's own vocabulary - SIP URIs, unix seconds, a
  // `type` that decides the row's whole meaning. normalizeCdrs is that
  // mapping; see lib/ringlogix-cdr.ts.
  const calls = normalizeCdrs(callsRes.items as RawCdr[]);

  /**
   * What the Billing tab can say about usage.
   *
   * Worked out from the call records, which is the only usage RingLogix
   * will hand over: there are no rated minutes and no line items on the
   * API. Labelled as such on the tab - these are call records added up,
   * not a bill.
   */
  const usage = (() => {
    let talk = 0, answered = 0, inbound = 0, outbound = 0, missed = 0;
    let first = Infinity, last = 0;
    for (const c of calls) {
      talk += c.talkSec;
      if (c.answered) answered += 1;
      if (c.missed) missed += 1;
      if (c.direction === "inbound") inbound += 1;
      else if (c.direction === "outbound") outbound += 1;
      if (c.startedAt < first) first = c.startedAt;
      if (c.startedAt > last) last = c.startedAt;
    }
    return {
      total: calls.length, talk, answered, inbound, outbound, missed,
      from: Number.isFinite(first) ? first : 0,
      to: last,
    };
  })();

  // Every row is a dial-plan rule, not necessarily an owned DID — skip rows
  // whose matchrule doesn't resolve to a real number, and dedupe by that
  // number (the same DID can have multiple routing rules).
  const phoneNumbers = Array.from(
    new Map(
      phoneNumbersRes.items
        .map((p) => [numberFromMatchrule(p.matchrule), p] as const)
        .filter((entry): entry is [string, DIDNumber] => entry[0] !== null && entry[0].length >= 10)
    ).values()
  );

  const defaultContact = { name: customer.contact, email: customer.email, phone: customer.phone };
  const allContacts = [
    { id: DEFAULT_CONTACT_ID, name: defaultContact.name, designation: "Primary Contact", email: defaultContact.email, phone: defaultContact.phone },
    ...(overlay?.contacts ?? []),
  ];
  const mainContact = allContacts.find((c) => c.id === (overlay?.mainContactId ?? DEFAULT_CONTACT_ID)) ?? allContacts[0];

  // Best-effort link to an in-progress project for this customer — projects
  // only store a free-text clientName (no RingLogix customer id), so this is
  // a fuzzy name match rather than a reliable foreign key.
  // Falls back to the upstream provider invoices when nobody has typed an ISP
  // into the profile yet — a hand-entered value always wins.
  const billed = findBilledIsp(customer.company);
  const billedPrimary = billed?.primary ? ISP_PROVIDERS[billed.primary.provider] : null;
  const billedBackup = billed?.backup ? ISP_PROVIDERS[billed.backup.provider] : null;
  // How many static IPs the provider invoices us for, across every circuit at
  // this customer — the target count for what should be recorded below.
  const billedStaticIps = billed?.services.reduce((n, s) => n + s.staticIps, 0) ?? 0;
  const savedStaticIps = overlay?.staticIps ?? [];

  const ongoingProject = projects
    .filter((p) => p.status !== "completed" && p.status !== "cancelled" && p.clientName)
    .map((p) => ({ project: p, score: matchScore(customer.company, p.clientName!) }))
    .filter((m) => m.score >= LIKELY_MATCH_THRESHOLD)
    .sort((a, b) => b.score - a.score)[0]?.project;

  return (
    <div>
      <Header
        title={customer.company}
        subtitle={`Domain ${customer.id}`}
        actions={
          <>
            <LiveIndicator
              live={live}
              refreshing={refreshing}
              agoSec={Math.max(0, Math.round((clock - refreshedAt) / 1000))}
              onToggle={() => setLive((v) => !v)}
              onRefresh={() => setPollNonce((n) => n + 1)}
            />
            <ExportMenu data={exportData} disabled={exportData().rows.length === 0} label="Export tab" />
            {backAction}
          </>
        }
      />

      {/* Overview */}
      <div className="bg-white border border-[#eaeaea] rounded-xl p-6 mb-6">
        <div className="flex items-start justify-between flex-wrap gap-3 mb-6">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-[#e8f2ff] flex items-center justify-center shrink-0">
              <Building2 className="w-5 h-5 text-[#0070f3]" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-[#0a0a0a] leading-tight">{customer.company}</h2>
              <p className="text-xs text-[#999] mt-0.5">Domain {customer.id} · Territory {customer.parentId}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-medium ${open ? "bg-[#e8fdf0] text-[#17c964]" : "bg-[#fdeaea] text-[#f31260]"}`}>
              {open ? "Active" : (customer.status || "Unknown")}
            </span>
            <button
              onClick={() => setEditOpen(true)}
              className="flex items-center gap-2 bg-[#0a0a0a] text-white text-sm font-medium px-4 py-2 rounded-lg hover:bg-[#333] transition-colors"
            >
              <Pencil className="w-3.5 h-3.5" />
              Edit
            </button>
          </div>
        </div>

        {ongoingProject && (
          <Link
            href={`/projects/${ongoingProject.id}`}
            className="flex items-center justify-between gap-3 px-4 py-3 mb-5 rounded-lg border border-[#eaeaea] bg-[#fafafa] hover:bg-[#f2f2f2] transition-colors group"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <FolderKanban className="w-4 h-4 text-[#0070f3] shrink-0" />
              <p className="text-sm text-[#0a0a0a] truncate">
                Ongoing project: <span className="font-medium">{ongoingProject.name}</span>
              </p>
              <span className={`shrink-0 inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium ${statusConfig[ongoingProject.status].bg} ${statusConfig[ongoingProject.status].text}`}>
                {statusConfig[ongoingProject.status].label}
              </span>
            </div>
            <ArrowUpRight className="w-3.5 h-3.5 text-[#999] group-hover:text-[#0a0a0a] transition-colors shrink-0" />
          </Link>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 pt-5 border-t border-[#f0f0f0]">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-5">
            <Field
              label="Internet Service Provider"
              value={canonicalIsp(overlay?.isp || billedPrimary?.name || "")}
              hint={canSeeBilling && !overlay?.isp && billedPrimary ? `From invoice #${billedPrimary.invoice.number}` : undefined}
            />
            <div className="min-w-0">
              <Field
                label="Backup Internet Service Provider"
                value={canonicalIsp(overlay?.backupIsp || billedBackup?.name || "")}
                hint={canSeeBilling && !overlay?.backupIsp && billedBackup ? `From invoice #${billedBackup.invoice.number}` : undefined}
              />
              <IspLookupLink address={overlay?.address ?? ""} className="mt-1.5" />
            </div>

            {/* What the circuits are billed under: the number you quote when
                you ring the provider about this customer. */}
            {(overlay?.ispAccounts ?? []).length > 0 && (
              <div className="min-w-0 sm:col-span-2">
                <p className="text-[10px] font-semibold text-[#999] uppercase tracking-wider mb-1">
                  Provider {(overlay?.ispAccounts ?? []).length === 1 ? "account" : "accounts"}
                </p>
                <div className="space-y-1.5">
                  {(overlay?.ispAccounts ?? []).map((a) => (
                    <div key={a.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
                      {a.provider && (
                        <span className="text-[11px] font-medium text-[#666] bg-[#f5f5f5] rounded px-1.5 py-0.5 shrink-0">
                          {a.provider}
                        </span>
                      )}
                      <span className="text-sm font-medium text-[#0a0a0a] tabular-nums">{a.accountNumber}</span>
                      {a.accountNumber && <CopyButton value={a.accountNumber} label="Account number" />}
                      {(a.serviceAddress || a.notes) && (
                        <span className="text-[11px] text-[#999] truncate" data-tip={[a.serviceAddress, a.notes].filter(Boolean).join(" · ")}>
                          {[a.serviceAddress, a.notes].filter(Boolean).join(" · ")}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
            {/* Where they are and their own site. Blank when we don't know,
                which is most of the point: the researched list said things
                like "not confirmed", and a field that says that is worse
                than one that says nothing. */}
            <Field
              label="Address"
              value={overlay?.address ?? ""}
              copy
              className="sm:col-span-2"
            />
            <Field
              label="Website"
              value={overlay?.website ?? ""}
              href={withScheme(overlay?.website)}
            />
            {canSeeBilling && (
              <>
                <Field label="Balance" value={customer.balance} />
                <Field label="Credit Limit" value={customer.creditLimit} />
              </>
            )}
            {/* Beside the address, because it answers the same question:
                where they are and whether anyone is there. */}
            <OfficeHours
              hours={overlay?.hours ?? emptyHours()}
              companyName={customer.company}
              address={overlay?.address ?? ""}
              onEdit={() => setEditOpen(true)}
            />
          </div>

          <div className="flex lg:justify-end">
            <ContactCarousel key={`${mainContact.id}-${allContacts.length}`} contacts={allContacts} mainContactId={mainContact.id} />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-8 gap-y-3 mt-5 pt-5 border-t border-[#f0f0f0]">
          <div className="flex items-center gap-2">
            <Phone className="w-4 h-4 text-[#17c964]" />
            <span className="text-sm font-semibold text-[#0a0a0a]">{phoneNumbersRes.status === "ok" ? phoneNumbers.length : "…"}</span>
            <span className="text-sm text-[#666]">Numbers</span>
          </div>
          <div className="flex items-center gap-2">
            <User className="w-4 h-4 text-[#7c3aed]" />
            <span className="text-sm font-semibold text-[#0a0a0a]">{subscribersRes.status === "ok" ? subscribers.length : "…"}</span>
            <span className="text-sm text-[#666]">Extensions</span>
          </div>
          <div className="flex items-center gap-2">
            <ListOrdered className="w-4 h-4 text-[#f5a524]" />
            <span className="text-sm font-semibold text-[#0a0a0a]">{queuesRes.status === "ok" ? queues.length : "…"}</span>
            <span className="text-sm text-[#666]">Call Queues</span>
          </div>
          <div className="flex items-center gap-2">
            <Smartphone className="w-4 h-4 text-[#0070f3]" />
            <span className="text-sm font-semibold text-[#0a0a0a]">{inventoryRes.status === "ok" ? hardwareCount : "…"}</span>
            <span className="text-sm text-[#666]">Devices</span>
          </div>
        </div>
      </div>

      {canSeeBilling && billed && <BilledIspCard billed={billed} />}

      {(savedStaticIps.length > 0 || billedStaticIps > 0) && (
        <StaticIpCard ips={savedStaticIps} billedCount={billedStaticIps} />
      )}

      <EditCustomerDetailsDrawer
        open={editOpen}
        onClose={() => setEditOpen(false)}
        customerId={id}
        companyName={customer.company}
        defaultContact={defaultContact}
        overlay={overlay}
        onSaved={setOverlay}
        suggestedIps={wanIps}
        billedStaticIps={billedStaticIps}
      />

      {/* Numbers / Extensions / Call Queues / Devices / Network */}
      <div className="bg-white border border-[#eaeaea] rounded-xl">
        <div className="flex items-center gap-1 px-3 pt-2 border-b border-[#eaeaea] overflow-x-auto scrollbar-none [&::-webkit-scrollbar]:hidden">
          {TABS.map((tab) => {
            const count =
              tab.key === "numbers" ? (phoneNumbersRes.status === "ok" ? phoneNumbers.length : null) :
              tab.key === "extensions" ? (subscribersRes.status === "ok" ? subscribers.length : null) :
              tab.key === "queues" ? (queuesRes.status === "ok" ? queues.length : null) :
              tab.key === "calls" ? (callsRes.status === "ok" ? calls.length : null) :
              tab.key === "recordings" ? (recordingsRes.status === "ok" ? recordings.length : null) :
              tab.key === "voicemail" ? (voicemailRes.status === "ok" ? voicemails.length : null) :
              // Counted once anything has settled, since the count is three
              // sources added up and one of them can fail on its own.
              tab.key === "devices" ? (hardwareLoading ? null : hardwareCount) :
              tab.key === "files" ? (files.loading ? null : files.files.length) :
              null;
            const isActive = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                onClick={() => setActiveTab(tab.key)}
                className={`flex items-center gap-1.5 px-3 py-2.5 text-sm font-medium border-b-2 whitespace-nowrap transition-colors ${
                  isActive ? "border-[#0070f3] text-[#0a0a0a]" : "border-transparent text-[#666] hover:text-[#0a0a0a]"
                }`}
              >
                <tab.icon className="w-3.5 h-3.5" />
                {tab.label}
                {count !== null && <span className="text-xs text-[#999]">({count})</span>}
              </button>
            );
          })}
        </div>

        {activeTab === "numbers" && (
          phoneNumbersRes.status !== "ok" ? (
            <SectionPending
              status={phoneNumbersRes.status}
              detail={phoneNumbersRes.detail}
              onRetry={loadSections}
            />
          ) : phoneNumbers.length === 0 ? (
            <p className="text-sm text-[#999] px-5 py-6 text-center">No phone numbers assigned.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-140">
                <thead>
                  <tr className="border-b border-[#eaeaea]">
                    <th className="text-left text-[10px] font-semibold text-[#999] uppercase tracking-wider px-5 py-3">Numbers</th>
                    <th className="text-left text-[10px] font-semibold text-[#999] uppercase tracking-wider px-5 py-3">Description</th>
                  </tr>
                </thead>
                <tbody>
                  {phoneNumbers.map((p, i) => {
                    const number = numberFromMatchrule(p.matchrule);
                    return (
                    <tr key={i} className="border-b border-[#f7f7f7] last:border-0 hover:bg-[#fafafa] transition-colors">
                      <td className="px-5 py-3 text-sm font-medium text-[#0a0a0a]">
                        <div className="flex items-center gap-1.5">
                          {number ? formatPhone(number) : "-"}
                          {number && <CopyButton value={number} label="number" />}
                        </div>
                      </td>
                      <td className="px-5 py-3 text-sm text-[#666]">{p.plan_description || "-"}</td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        )}

        {activeTab === "extensions" && (
          subscribersRes.status !== "ok" ? (
            <SectionPending
              status={subscribersRes.status}
              detail={subscribersRes.detail}
              onRetry={loadSections}
            />
          ) : subscribers.length === 0 ? (
            <p className="text-sm text-[#999] px-5 py-6 text-center">No extensions found.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-140">
                <thead>
                  <tr className="border-b border-[#eaeaea]">
                    <th className="text-left text-[10px] font-semibold text-[#999] uppercase tracking-wider px-5 py-3">Ext</th>
                    <th className="text-left text-[10px] font-semibold text-[#999] uppercase tracking-wider px-5 py-3">Name</th>
                    <th className="text-left text-[10px] font-semibold text-[#999] uppercase tracking-wider px-5 py-3">Login</th>
                    <th className="text-left text-[10px] font-semibold text-[#999] uppercase tracking-wider px-5 py-3">Email</th>
                    <th className="text-left text-[10px] font-semibold text-[#999] uppercase tracking-wider px-5 py-3">Scope</th>
                    <th className="text-left text-[10px] font-semibold text-[#999] uppercase tracking-wider px-5 py-3">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {subscribers.map((s, i) => (
                    <tr key={i} className="border-b border-[#f7f7f7] last:border-0 hover:bg-[#fafafa] transition-colors">
                      <td className="px-5 py-3 text-sm font-medium text-[#0a0a0a]">{s.user || "-"}</td>
                      <td className="px-5 py-3 text-sm text-[#666]">{[s.first_name, s.last_name].filter(Boolean).join(" ") || "-"}</td>
                      <td className="px-5 py-3 text-sm text-[#666]">{s.subscriber_login || "-"}</td>
                      <td className="px-5 py-3 text-sm text-[#666]">{s.email || "-"}</td>
                      <td className="px-5 py-3 text-sm text-[#666]">{s.scope || "-"}</td>
                      <td className="px-5 py-3 text-sm text-[#666]">{s.account_status || "-"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        )}

        {activeTab === "queues" && (
          queuesRes.status !== "ok" ? (
            <SectionPending
              status={queuesRes.status}
              detail={queuesRes.detail}
              onRetry={loadSections}
            />
          ) : (
            <GenericTable rows={queues} emptyLabel="No call queues configured." />
          )
        )}

        {activeTab === "devices" && (
          hardwareFailed || (hardwareCount === 0 && hardwareLoading) ? (
            <SectionPending
              status={hardwareFailed ? (hardwareDenied ? "denied" : "error") : "loading"}
              detail={hardwareDenied}
              onRetry={loadSections}
            />
          ) : hardwareCount === 0 ? (
            <p className="text-sm text-[#999] px-5 py-6 text-center">
              No devices on file for this customer, in RingLogix, GDMS or UniFi.
            </p>
          ) : (
            <>
              {/* Phones, from RingLogix's own inventory. */}
              {inventory.length > 0 && (
                <>
                  <DeviceGroupHeader icon={Smartphone} title="Phones" count={inventory.length} source="RingLogix" />
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-140">
                      <thead>
                        <tr className="border-b border-[#eaeaea]">
                          {["MAC Address", "Model", "Extensions", "Status", "Notes"].map((h) => (
                            <th
                              key={h}
                              className="text-left text-[10px] font-semibold text-[#999] uppercase tracking-wider px-5 py-3"
                            >
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {inventory.map((d, i) => {
                          const mac = (d.mac ?? "").toLowerCase();
                          const reg = mac ? registrationByMac.get(mac) : undefined;
                          // "registered_endpoint" is the one mode that means
                          // a phone is actually talking to the platform.
                          const online = reg?.mode === "registered_endpoint";
                          const lines = devicesLines(d);
                          return (
                            <tr
                              key={d.mac ?? `row-${i}`}
                              className="border-b border-[#f7f7f7] last:border-0 hover:bg-[#fafafa] transition-colors"
                            >
                              <td className="px-5 py-3">
                                <div className="flex items-center gap-1.5">
                                  <span className="text-sm font-mono font-medium text-[#0a0a0a]">
                                    {d.mac ? d.mac.toUpperCase() : "-"}
                                  </span>
                                  {d.mac && <CopyButton value={d.mac.toUpperCase()} label="MAC address" />}
                                </div>
                                {reg?.user_agent && <p className="text-[10px] text-[#bbb] mt-0.5">{reg.user_agent}</p>}
                              </td>
                              <td className="px-5 py-3 text-sm text-[#666] whitespace-nowrap">{d.model || "-"}</td>
                              <td className="px-5 py-3">
                                {lines.length === 0 ? (
                                  <span className="text-sm text-[#ccc]">Not assigned</span>
                                ) : (
                                  <div className="flex flex-wrap gap-1">
                                    {lines.map((ext) => (
                                      <span
                                        key={ext}
                                        className="text-[11px] font-medium text-[#666] bg-[#f5f5f5] rounded px-1.5 py-0.5"
                                      >
                                        {ext}
                                      </span>
                                    ))}
                                  </div>
                                )}
                                {reg?.sub_fullname && (
                                  <p className="text-[10px] text-[#bbb] mt-1">{reg.sub_fullname}</p>
                                )}
                              </td>
                              <td className="px-5 py-3 whitespace-nowrap">
                                <DeviceStatus
                                  online={online}
                                  label={online ? "Registered" : reg ? "Known, not registered" : "Not registered"}
                                />
                              </td>
                              <td className="px-5 py-3 text-sm text-[#666]">{d.notes || "-"}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  {devicesRes.status === "ok" && unprovisioned.length > 0 && (
                    <p className="text-[11px] text-[#999] px-5 py-3 border-t border-[#f4f4f4]">
                      {unprovisioned.length} other registration{unprovisioned.length === 1 ? "" : "s"} on this account
                      with no device in inventory: softphones, apps, and extensions that answer calls without a phone.
                    </p>
                  )}
                </>
              )}

              {/* Grandstream kit, from GDMS: ATAs, DECT bases, fax boxes. */}
              {gdmsDevices.length > 0 && (
                <>
                  <DeviceGroupHeader icon={Router} title="Grandstream" count={gdmsDevices.length} source="GDMS" />
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-140">
                      <thead>
                        <tr className="border-b border-[#eaeaea]">
                          {["Device", "Model", "IP Address", "Firmware", "Status"].map((h) => (
                            <th
                              key={h}
                              className="text-left text-[10px] font-semibold text-[#999] uppercase tracking-wider px-5 py-3"
                            >
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {gdmsDevices.map((d) => (
                          <tr
                            key={d.mac}
                            className="border-b border-[#f7f7f7] last:border-0 hover:bg-[#fafafa] transition-colors"
                          >
                            <td className="px-5 py-3">
                              <p className="text-sm font-medium text-[#0a0a0a]">{d.name || "-"}</p>
                              <div className="flex items-center gap-1.5">
                                <span className="text-[11px] font-mono text-[#999]">{d.mac}</span>
                                <CopyButton value={d.mac} label="MAC address" />
                              </div>
                            </td>
                            <td className="px-5 py-3 text-sm text-[#666] whitespace-nowrap">{d.model || "-"}</td>
                            <td className="px-5 py-3 text-sm font-mono text-[#666] whitespace-nowrap">
                              {d.privateIp || d.publicIp || "-"}
                            </td>
                            <td className="px-5 py-3 text-sm text-[#666] whitespace-nowrap">
                              {d.firmwareVersion || "-"}
                            </td>
                            <td className="px-5 py-3 whitespace-nowrap">
                              <DeviceStatus
                                online={(d.status ?? "").toLowerCase() === "online"}
                                label={d.status ? d.status[0].toUpperCase() + d.status.slice(1) : "Unknown"}
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}

              {/* The network itself, from the linked UniFi site. */}
              {unifiDevices.length > 0 && (
                <>
                  <DeviceGroupHeader icon={Wifi} title="Network" count={unifiDevices.length} source="UniFi" />
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-140">
                      <thead>
                        <tr className="border-b border-[#eaeaea]">
                          {["Device", "Model", "IP Address", "Firmware", "Status"].map((h) => (
                            <th
                              key={h}
                              className="text-left text-[10px] font-semibold text-[#999] uppercase tracking-wider px-5 py-3"
                            >
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {unifiDevices.map((d) => (
                          <tr
                            key={d.id}
                            className="border-b border-[#f7f7f7] last:border-0 hover:bg-[#fafafa] transition-colors"
                          >
                            <td className="px-5 py-3">
                              <p className="text-sm font-medium text-[#0a0a0a]">{d.name || d.shortname || "-"}</p>
                              {d.mac && (
                                <div className="flex items-center gap-1.5">
                                  <span className="text-[11px] font-mono text-[#999]">{d.mac.toUpperCase()}</span>
                                  <CopyButton value={d.mac.toUpperCase()} label="MAC address" />
                                </div>
                              )}
                            </td>
                            <td className="px-5 py-3 text-sm text-[#666] whitespace-nowrap">
                              {d.model || d.shortname || "-"}
                              {d.productLine && d.productLine !== "network" && (
                                <span className="ml-1.5 text-[10px] text-[#bbb] capitalize">{d.productLine}</span>
                              )}
                            </td>
                            <td className="px-5 py-3 text-sm font-mono text-[#666] whitespace-nowrap">{d.ip || "-"}</td>
                            <td className="px-5 py-3 text-sm text-[#666] whitespace-nowrap">{d.version || "-"}</td>
                            <td className="px-5 py-3 whitespace-nowrap">
                              <DeviceStatus
                                online={(d.status ?? "").toLowerCase() === "online"}
                                label={d.status ? d.status[0].toUpperCase() + d.status.slice(1) : "Unknown"}
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
              {(hardwareLoading || hardwareMissing.length > 0) && (
                <p className="text-[11px] text-[#999] px-5 py-3 border-t border-[#f4f4f4] flex items-center gap-2">
                  {hardwareLoading ? (
                    <>
                      <RefreshCw className="w-3 h-3 animate-spin" />
                      Still checking {[
                        inventoryRes.status === "loading" && "RingLogix",
                        gdmsRes.status === "loading" && "GDMS",
                        unifiDevicesRes.status === "loading" && "UniFi",
                      ].filter(Boolean).join(", ")}…
                    </>
                  ) : (
                    <>
                      {inventoryRes.status === "denied" ? (
                        <>
                          RingLogix won&apos;t let us read this account&apos;s phones
                          {[gdmsRes, unifiDevicesRes].some((r) => r.status === "error")
                            ? ", and GDMS or UniFi didn't answer"
                            : ""}, so there may be more hardware than this.
                        </>
                      ) : (
                        <>
                          Couldn&apos;t reach {[
                            inventoryRes.status === "error" && "RingLogix",
                            gdmsRes.status === "error" && "GDMS",
                            unifiDevicesRes.status === "error" && "UniFi",
                          ].filter(Boolean).join(", ")}, so there may be more hardware than this.
                          <button onClick={loadSections} className="text-[#0070f3] hover:underline">Retry</button>
                        </>
                      )}
                    </>
                  )}
                </p>
              )}
            </>
          )
        )}

        {activeTab === "calls" && (
          callsRes.status !== "ok" ? (
            <SectionPending
              status={callsRes.status}
              detail={callsRes.detail}
              onRetry={() => retryHeavy("calls")}
            />
          ) : calls.length === 0 ? (
            <p className="text-sm text-[#999] px-5 py-6 text-center">
              No calls on record for this customer.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-140">
                <thead>
                  <tr className="border-b border-[#eaeaea]">
                    <th className="text-left text-[10px] font-semibold text-[#999] uppercase tracking-wider px-5 py-3">When</th>
                    <th className="text-left text-[10px] font-semibold text-[#999] uppercase tracking-wider px-5 py-3">Call</th>
                    <th className="text-left text-[10px] font-semibold text-[#999] uppercase tracking-wider px-5 py-3">Ext</th>
                    <th className="text-left text-[10px] font-semibold text-[#999] uppercase tracking-wider px-5 py-3">Duration</th>
                    <th className="text-left text-[10px] font-semibold text-[#999] uppercase tracking-wider px-5 py-3">Talk</th>
                    <th className="text-left text-[10px] font-semibold text-[#999] uppercase tracking-wider px-5 py-3">Result</th>
                  </tr>
                </thead>
                <tbody>
                  {calls.map((c) => {
                    const other = counterparty(c);
                    return (
                      <tr key={c.id} className="border-b border-[#f7f7f7] last:border-0 hover:bg-[#fafafa] transition-colors">
                        <td className="px-5 py-3 text-sm text-[#666] whitespace-nowrap">{callWhen(c.startedAt)}</td>
                        <td className="px-5 py-3 text-sm text-[#0a0a0a]">
                          <div className="flex items-center gap-2">
                            <DirectionIcon call={c} />
                            <div className="min-w-0">
                              <div className="font-medium truncate">
                                {other.number ? formatPhone(other.number) : "Unknown"}
                              </div>
                              {other.name && (
                                <div className="text-xs text-[#999] truncate">{other.name}</div>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="px-5 py-3 text-sm text-[#666]">{c.extension || "-"}</td>
                        <td className="px-5 py-3 text-sm text-[#666] whitespace-nowrap">{formatDuration(c.durationSec)}</td>
                        <td className="px-5 py-3 text-sm text-[#666] whitespace-nowrap">{formatDuration(c.talkSec)}</td>
                        <td className="px-5 py-3 text-sm">
                          <span
                            className={`inline-block px-2 py-0.5 rounded-md text-xs font-medium ${
                              c.missed ? "bg-[#fef2f2] text-[#b91c1c]"
                                : c.voicemail ? "bg-[#fff7e6] text-[#92400e]"
                                : c.answered ? "bg-[#f0fdf4] text-[#15803d]"
                                : "bg-[#f5f5f5] text-[#666]"
                            }`}
                          >
                            {c.missed ? "Missed" : c.voicemail ? "Voicemail" : c.answered ? "Answered" : "No answer"}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        )}

        {activeTab === "recordings" && (
          recordingsRes.status !== "ok" ? (
            <SectionPending
              status={recordingsRes.status}
              detail={recordingsRes.detail}
              onRetry={() => retryHeavy("recordings")}
            />
          ) : (
            <>
              <div className="px-5 py-3 border-b border-[#f7f7f7] text-xs text-[#999]">
                {/* Said plainly: "none of the 183 calls we looked at were
                    recorded" is a different answer to "no recordings", and
                    the old wording gave the second for both. */}
                Last 7 days
                {recordingScan
                  ? ` · ${recordingScan.asked} of ${recordingScan.scanned} calls checked for audio`
                  : ""}
. RingLogix has no endpoint that lists a domain&apos;s recordings, so this walks
                recent calls and asks about each one - which is why this tab refreshes every
                ten minutes rather than on the page&apos;s normal beat. Use Refresh for sooner.
              </div>
              {recordings.length === 0 ? (
                <p className="text-sm text-[#999] px-5 py-6 text-center">
                  No recorded calls in this window.
                </p>
              ) : (
                <div className="divide-y divide-[#f7f7f7]">
                  {recordings.map(({ call, recording }) => {
                    const other = counterparty(call);
                    return (
                      <div key={recording.playUrl} className="px-5 py-3 flex items-center gap-4 flex-wrap hover:bg-[#fafafa] transition-colors">
                        <div className="flex items-center gap-2 min-w-50 flex-1">
                          <DirectionIcon call={call} />
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-[#0a0a0a] truncate">
                              {other.number ? formatPhone(other.number) : "Unknown"}
                              {other.name ? ` · ${other.name}` : ""}
                            </div>
                            <div className="text-xs text-[#999]">
                              {callWhen(call.startedAt)}
                              {call.extension ? ` · ext ${call.extension}` : ""}
                              {` · ${formatDuration(recording.seconds)}`}
                            </div>
                          </div>
                        </div>
                        {/* preload="none" deliberately: a page of twenty
                            recordings would otherwise pull twenty WAVs
                            through the proxy before anyone pressed play. */}
                        <audio
                          controls
                          preload="none"
                          src={recording.playUrl}
                          className="h-9 max-w-full"
                        />
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )
        )}

        {activeTab === "voicemail" && (
          voicemailRes.status !== "ok" ? (
            <SectionPending
              status={voicemailRes.status}
              detail={voicemailRes.detail}
              onRetry={() => retryHeavy("voicemail")}
            />
          ) : voicemails.length === 0 ? (
            <p className="text-sm text-[#999] px-5 py-6 text-center">
              No voicemail in any mailbox on this domain.
            </p>
          ) : (
            <div className="divide-y divide-[#f7f7f7]">
              {voicemails.map((v) => (
                <div key={v.id} className="px-5 py-3 hover:bg-[#fafafa] transition-colors">
                  <div className="flex items-center gap-4 flex-wrap">
                    <div className="flex items-center gap-2 min-w-50 flex-1">
                      <Voicemail className="w-3.5 h-3.5 text-[#92400e] shrink-0" />
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-[#0a0a0a] truncate">
                          {v.fromNumber ? formatPhone(v.fromNumber) : "Unknown caller"}
                          {v.fromName ? ` · ${v.fromName}` : ""}
                        </div>
                        <div className="text-xs text-[#999] truncate">
                          {v.recordedAt}
                          {` · ${v.mailboxName || "ext"} ${v.mailbox}`}
                          {` · ${formatDuration(v.seconds)}`}
                          {v.forwarded ? " · forwarded" : ""}
                        </div>
                      </div>
                    </div>
                    <audio controls preload="none" src={v.playUrl} className="h-9 max-w-full" />
                  </div>
                  {v.transcription && (
                    <p className="text-xs text-[#666] mt-2 bg-[#fafafa] rounded-md px-3 py-2">
                      {v.transcription}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )
        )}

        {activeTab === "billing" && (
          !canSeeBilling ? (
            <p className="text-sm text-[#999] px-5 py-6 text-center">
              Balances are a separate permission. Ask an administrator for the billing option.
            </p>
          ) : (
            <div className="p-5 space-y-5">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {[
                  { label: "Balance", value: customer.balance || "-" },
                  { label: "Credit limit", value: customer.creditLimit || "-" },
                  { label: "Account status", value: customer.status || "-" },
                  { label: "Domain", value: customer.id },
                ].map((f) => (
                  <div key={f.label} className="bg-[#fafafa] rounded-lg px-4 py-3">
                    <div className="text-[10px] font-semibold text-[#999] uppercase tracking-wider">{f.label}</div>
                    <div className="text-sm font-medium text-[#0a0a0a] mt-1 truncate">{f.value}</div>
                  </div>
                ))}
              </div>

              {/* Usage, not a bill. Said in those words on the page, because
                  a table of minutes next to a balance reads like an invoice
                  and this is nothing of the kind. */}
              <div>
                <h3 className="text-sm font-semibold text-[#0a0a0a] mb-1">Usage on record</h3>
                <p className="text-xs text-[#999] mb-3">
                  Added up from this customer&apos;s call records
                  {usage.from ? ` (${callWhen(usage.from)} to ${callWhen(usage.to)})` : ""}.
                  These are calls that happened, not rated charges.
                </p>
                {callsRes.status === "loading" ? (
                  <p className="text-sm text-[#999]">Loading call records...</p>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                    {[
                      { label: "Calls", value: String(usage.total) },
                      { label: "Talk time", value: formatDuration(usage.talk) },
                      { label: "Inbound", value: String(usage.inbound) },
                      { label: "Outbound", value: String(usage.outbound) },
                      { label: "Missed", value: String(usage.missed) },
                    ].map((f) => (
                      <div key={f.label} className="bg-[#eff6ff] rounded-lg px-4 py-3">
                        <div className="text-[10px] font-semibold text-[#999] uppercase tracking-wider">{f.label}</div>
                        <div className="text-sm font-medium text-[#0a0a0a] mt-1">{f.value}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* The honest part. Without it somebody keeps looking for an
                  invoice tab that cannot exist. */}
              <div className="bg-[#fff7e6] rounded-lg px-4 py-3">
                <div className="flex items-start gap-2">
                  <AlertCircle className="w-3.5 h-3.5 text-[#92400e] mt-0.5 shrink-0" />
                  <div className="text-xs text-[#92400e]">
                    <span className="font-semibold">No invoices over the API.</span>{" "}
                    The balance and credit limit above come from the reseller portal&apos;s own
                    customer list. RingLogix keeps invoices, line items and rated minutes in its
                    RingOS billing API, which it publishes as unavailable, and the
                    <code className="font-mono"> reseller_client </code>
                    object the app used to call does not exist. There is nothing further to pull
                    in until RingLogix opens that up.
                  </div>
                </div>
              </div>
            </div>
          )
        )}

        {activeTab === "unifi" && (
          <CustomerUnifiPanel customerId={id} companyName={customer.company} bare />
        )}

        {activeTab === "files" && <CustomerFiles customerId={id} customerName={customer.company} />}
      </div>
    </div>
  );
}

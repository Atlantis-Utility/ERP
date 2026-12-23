"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import Header from "@/components/layout/Header";
import LiveIndicator from "@/components/ui/LiveIndicator";
import { useLiveRefresh } from "@/lib/use-live-refresh";
import CopyButton from "@/components/ui/CopyButton";
import Select from "@/components/ui/Select";
import ExportMenu from "@/components/ui/ExportMenu";
import CustomerLogo from "@/components/customers/CustomerLogo";
import { customerStatusKey, balanceAmount, creditLimitAmount, type CustomerStatusKey } from "@/lib/customer-status";
import { listUnifiLinks } from "@/lib/db/unifi-links";
import { useAuth } from "@/lib/auth-context";
import { CUSTOMER_BILLING, hasPageOption } from "@/lib/page-options";
import { Building2, RefreshCw, AlertCircle, Search, Wifi, DollarSign, ChevronRight } from "lucide-react";

import { formatPhone } from "@/lib/utils";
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

type ViewState = "loading" | "unconfigured" | "error" | "ok";
type StatusFilter = "all" | CustomerStatusKey;
type SortKey = "balance-desc" | "balance-asc" | "credit-desc" | "credit-asc" | "company-asc" | "company-desc";
type UnifiFilter = "all" | "linked" | "unlinked";
type PaymentFilter = "all" | "unpaid";

const STATUS_CONFIG: Record<CustomerStatusKey, { label: string; badge: string }> = {
  open:        { label: "Open",       badge: "badge badge-green" },
  suspended:   { label: "Suspended",  badge: "badge badge-amber" },
  terminated:  { label: "Terminated", badge: "badge badge-rose" },
  other:       { label: "Unknown",    badge: "badge badge-neutral" },
};

// Sorting by what somebody owes is a way of reading the balance column
// even with the column gone, so these two go with it (lib/page-options.ts).
const BILLING_SORTS: SortKey[] = ["balance-desc", "balance-asc", "credit-desc", "credit-asc"];

const SORT_OPTIONS: { value: SortKey; label: string }[] = [
  { value: "balance-desc", label: "Balance Owed: High to Low" },
  { value: "balance-asc",  label: "Balance Owed: Low to High" },
  { value: "credit-desc",  label: "Credit Limit: High to Low" },
  { value: "credit-asc",   label: "Credit Limit: Low to High" },
  { value: "company-asc",  label: "Company: A to Z" },
  { value: "company-desc", label: "Company: Z to A" },
];

/** The company's initials, for the tile that stands in for a logo. */
function initials(name: string): string {
  const words = name.replace(/[^A-Za-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  if (!words.length) return "?";
  return (words[0][0] + (words[1]?.[0] ?? "")).toUpperCase();
}

/** The states where there is no table to draw, in the page's own voice. */
function Placeholder({
  state,
  error,
  filtering,
  onRetry,
  onClear,
}: {
  state: ViewState;
  error: string;
  filtering: boolean;
  onRetry: () => void;
  onClear: () => void;
}) {
    if (state === "loading")
      return (
        <div className="px-6 py-16 text-center">
          <RefreshCw className="w-6 h-6 animate-spin text-fg-muted mx-auto mb-3" />
          <p className="text-sm text-fg-muted">Reading the reseller portal…</p>
        </div>
      );
    if (state === "unconfigured")
      return (
        <div className="px-6 py-16 text-center">
          <span className="w-10 h-10 rounded-full bg-tint-amber text-ink-amber flex items-center justify-center mx-auto mb-3">
            <AlertCircle className="w-5 h-5" />
          </span>
          <p className="font-display text-[15px] font-bold text-fg mb-1">Portal login not configured</p>
          <p className="text-[12.5px] text-fg-muted max-w-sm mx-auto">
            Add <code className="bg-fill px-1 rounded">RINGLOGIX_USERNAME</code> and{" "}
            <code className="bg-fill px-1 rounded">RINGLOGIX_PASSWORD</code> to{" "}
            <code className="bg-fill px-1 rounded">.env.local</code>, then restart the server.
          </p>
        </div>
      );
    if (state === "error")
      return (
        <div className="px-6 py-16 text-center">
          <span className="w-10 h-10 rounded-full bg-tint-rose text-ink-rose flex items-center justify-center mx-auto mb-3">
            <AlertCircle className="w-5 h-5" />
          </span>
          <p className="font-display text-[15px] font-bold text-fg mb-1">Couldn&apos;t load the customer list</p>
          <p className="text-[12.5px] text-fg-muted mb-4 max-w-md mx-auto break-words">{error}</p>
          <button onClick={() => onRetry()} className="btn btn-secondary btn-sm">
            Try again
          </button>
        </div>
      );
    return (
      <div className="px-6 py-16 text-center">
        <span className="w-10 h-10 rounded-full bg-fill text-fg-muted flex items-center justify-center mx-auto mb-3">
          <Building2 className="w-5 h-5" />
        </span>
        <p className="font-display text-[15px] font-bold text-fg mb-1">
          {filtering ? "Nothing matches that" : "No customers yet"}
        </p>
        {filtering && (
          <button onClick={onClear} className="btn btn-plain btn-sm mt-1">
            Clear the filters
          </button>
        )}
      </div>
    );
}

export default function CustomersPage() {
  const { authUser } = useAuth();
  // Whether this person is allowed to see money here at all: balances,
  // credit limits, and the filters and sorts that read them back out.
  // Administrators always are; anyone else needs it granted on their
  // employee record. See lib/page-options.ts.
  const canSeeBilling = hasPageOption(CUSTOMER_BILLING, authUser);
  const [state, setState] = useState<ViewState>("loading");
  const [customers, setCustomers] = useState<PortalCustomer[]>([]);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  // Open by default: 52 of the 207 accounts are terminated and another
  // handful suspended, and a list that leads with them answers a question
  // nobody opened the page to ask.
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("open");
  const [sortKey, setSortKey] = useState<SortKey>("balance-desc");
  const [unifiFilter, setUnifiFilter] = useState<UnifiFilter>("all");
  const [paymentFilter, setPaymentFilter] = useState<PaymentFilter>("all");
  const [linkedIds, setLinkedIds] = useState<Set<string>>(new Set());

  async function load(silent = false, fresh = false) {
    if (!silent) setState("loading");
    try {
      const res = await fetch(`/api/ringlogix/customers${fresh ? "?fresh=1" : ""}`);
      if (res.status === 503) { if (!silent) setState("unconfigured"); return; }
      if (!res.ok) { const d = await res.json(); throw new Error(d.error); }
      const data = await res.json();
      const arr: PortalCustomer[] = Array.isArray(data) ? data : (data.data ?? []);
      setCustomers(arr);
      setState("ok");
      try { localStorage.setItem("sc:customers", JSON.stringify(arr)); } catch {}
    } catch (e) {
      if (!silent) { setError(e instanceof Error ? e.message : "Failed to load"); setState("error"); }
    }
  }


  // Polled without the cache bypass on purpose: this list comes from the
  // reseller portal, which is a scraped human web session costing ~6.6s per
  // login. Forcing one every minute per open tab is how an account gets
  // locked. The server decides what is stale enough to re-scrape
  // (lib/ringlogix-customer-source.ts, 15 minutes); the Refresh button
  // still forces a live one.
  const liveState = useLiveRefresh({
    intervalMs: 60_000,
    freshOnPoll: false,
    onRefresh: (fresh) => load(true, fresh),
  });
  useEffect(() => {
    try {
      const c = localStorage.getItem("sc:customers");
      if (c) { setCustomers(JSON.parse(c)); setState("ok"); load(true); }
      else load();
    } catch { load(); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    listUnifiLinks()
      .then((links) => setLinkedIds(new Set(links.map((l) => l.customerId))))
      .catch(() => {});
  }, []);

  const filtered = customers.filter((c) => {
    const q = search.toLowerCase();
    const matchesSearch =
      c.company?.toLowerCase().includes(q) ||
      c.contact?.toLowerCase().includes(q) ||
      c.email?.toLowerCase().includes(q);
    const matchesStatus = statusFilter === "all" || customerStatusKey(c.status) === statusFilter;
    const isLinked = linkedIds.has(c.id);
    const matchesUnifi = unifiFilter === "all" || (unifiFilter === "linked" ? isLinked : !isLinked);
    const matchesPayment = paymentFilter === "all" || balanceAmount(c.balance) > 0;
    return matchesSearch && matchesStatus && matchesUnifi && matchesPayment;
  });

  // Not state: the grant can be revoked mid-session (auth-context keeps
  // it live), and setting state from that in an effect is what the React
  // Compiler rule forbids. Falling back to A-Z leaves the list in a sane
  // order rather than an arbitrary one.
  const effectiveSort: SortKey =
    canSeeBilling || !BILLING_SORTS.includes(sortKey) ? sortKey : "company-asc";

  const sorted = useMemo(() => {
    return [...filtered].sort((a, b) => {
      switch (effectiveSort) {
        case "balance-desc": return balanceAmount(b.balance) - balanceAmount(a.balance);
        case "balance-asc":  return balanceAmount(a.balance) - balanceAmount(b.balance);
        case "credit-desc":  return creditLimitAmount(b.creditLimit) - creditLimitAmount(a.creditLimit);
        case "credit-asc":   return creditLimitAmount(a.creditLimit) - creditLimitAmount(b.creditLimit);
        case "company-asc":  return a.company.localeCompare(b.company);
        case "company-desc": return b.company.localeCompare(a.company);
      }
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtered, effectiveSort]);

  const openCount = customers.filter((c) => customerStatusKey(c.status) === "open").length;
  const suspendedCount = customers.filter((c) => customerStatusKey(c.status) === "suspended").length;
  const terminatedCount = customers.filter((c) => customerStatusKey(c.status) === "terminated").length;
  const totalOwed = customers.reduce((s, c) => s + Math.max(balanceAmount(c.balance), 0), 0);
  const owingCount = customers.filter((c) => balanceAmount(c.balance) > 0).length;
  // The scale the row bars are drawn against. One account carrying most of
  // the debt is the thing worth seeing, and that only shows if every bar is
  // measured against the same largest balance rather than against itself.
  const maxBalance = customers.reduce((m, c) => Math.max(m, balanceAmount(c.balance)), 0);
  const linkedCount = customers.filter((c) => linkedIds.has(c.id)).length;
  const filtering = Boolean(search) || statusFilter !== "all" || unifiFilter !== "all" || paymentFilter !== "all";

  const exportData = () => ({
    filename: "customers",
    title: "Customers",
    // The export is the same table: a column withheld on screen cannot
    // come back as a spreadsheet.
    headers: [
      "Company", "Contact", "Email", "Phone",
      ...(canSeeBilling ? ["Balance", "Credit Limit"] : []),
      "Status",
    ],
    rows: sorted.map((c) => [
      c.company || "-", c.contact || "-", c.email || "-", c.phone || "-",
      ...(canSeeBilling ? [c.balance || "-", c.creditLimit || "-"] : []),
      c.status || "-",
    ]),
  });

  function clearFilters() {
    setSearch("");
    setStatusFilter("all");
    setUnifiFilter("all");
    setPaymentFilter("all");
  }

  return (
    <div>
      <Header
        title="Customers"
        subtitle="Every account on the reseller, read live from the RingLogix portal"
        actions={
          <>
            <LiveIndicator state={liveState} />
            <ExportMenu data={exportData} disabled={state !== "ok" || sorted.length === 0} />
          </>
        }
      />

      {/* ── Summary ribbon ───────────────────────────────────────────────────
          The counters are the filter. Reading "52 terminated" and then
          hunting for a separate control that shows them is two steps for
          one thought, and the number is already the thing being pointed
          at. The status chips that used to sit in the toolbar are gone for
          the same reason: two controls for one filter is how a page ends
          up disagreeing with itself. ── */}
      <div className="card grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-px bg-line mb-4 overflow-hidden">
        {([
          { key: "all" as const, label: "Accounts", value: customers.length, tint: "text-fg" },
          { key: "open" as const, label: "Open", value: openCount, tint: "text-ink-green" },
          { key: "suspended" as const, label: "Suspended", value: suspendedCount, tint: "text-ink-amber" },
          { key: "terminated" as const, label: "Terminated", value: terminatedCount, tint: "text-ink-rose" },
        ]).map((k) => (
          <button
            key={k.key}
            type="button"
            onClick={() => setStatusFilter(k.key)}
            aria-pressed={statusFilter === k.key}
            data-tip={k.key === "all" ? "Show every account" : `Show only ${k.label.toLowerCase()} accounts`}
            className={`px-4 py-3.5 md:px-5 md:py-4 text-left transition-colors ${
              statusFilter === k.key
                ? "bg-brand-tint ring-1 ring-inset ring-brand/30"
                : "bg-surface hover:bg-surface-2"
            }`}
          >
            <p className={`font-display text-[22px] font-bold tabular-nums leading-none truncate ${k.tint}`}>
              {state === "ok" ? k.value : "-"}
            </p>
            <p className="text-[11px] text-fg-muted mt-1.5 font-medium uppercase tracking-wide truncate">{k.label}</p>
          </button>
        ))}

        {/* The fifth cell is whichever figure this person is allowed to see:
            money if they hold the billing grant, coverage if they don't. */}
        <div className="bg-surface px-4 py-3.5 md:px-5 md:py-4 col-span-2 sm:col-span-3 lg:col-span-1">
          <p className="font-display text-[22px] font-bold tabular-nums leading-none text-fg truncate">
            {state !== "ok"
              ? "-"
              : canSeeBilling
                ? `$${Math.round(totalOwed).toLocaleString("en-US")}`
                : linkedCount}
          </p>
          <p className="text-[11px] text-fg-muted mt-1.5 font-medium uppercase tracking-wide truncate">
            {canSeeBilling ? `Owed by ${owingCount}` : "UniFi linked"}
          </p>
        </div>
      </div>

      {/* ── Toolbar: search on the left, the narrowing controls together on
          the right, one row. ── */}
      <div className="flex flex-wrap items-center gap-2.5 mb-3">
        <div className="relative flex-1 min-w-52 max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-fg-muted pointer-events-none" />
          <input
            type="text"
            placeholder="Search company, contact or email"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="input h-8 pl-8 rounded-full"
          />
        </div>

        <div className="ml-auto flex items-center gap-2.5 flex-wrap">
          <div className="segmented">
            {([
              { value: "all", label: "All sites" },
              { value: "linked", label: "Linked" },
              { value: "unlinked", label: "Unlinked" },
            ] as const).map((f) => (
              <button
                key={f.value}
                onClick={() => setUnifiFilter(f.value)}
                aria-pressed={unifiFilter === f.value}
                className="segmented-item inline-flex items-center gap-1.5"
              >
                {f.value === "all" ? null : <Wifi className="w-3 h-3" />}
                {f.label}
              </button>
            ))}
          </div>

          {canSeeBilling && (
            <button
              onClick={() => setPaymentFilter(paymentFilter === "unpaid" ? "all" : "unpaid")}
              data-tip="Balance owed > 0: RingLogix only exposes a running balance, not per-invoice payment dates, so this can't be scoped to a specific month"
              aria-pressed={paymentFilter === "unpaid"}
              className={`btn btn-sm ${paymentFilter === "unpaid" ? "bg-tint-rose text-ink-rose font-semibold" : "btn-secondary"}`}
            >
              <DollarSign />
              Owes money
            </button>
          )}

          <div className="w-full sm:w-52">
            <Select
              value={effectiveSort}
              onChange={(v) => setSortKey(v as SortKey)}
              options={canSeeBilling ? SORT_OPTIONS : SORT_OPTIONS.filter((o) => !BILLING_SORTS.includes(o.value))}
            />
          </div>
        </div>
      </div>

      {filtering && state === "ok" && (
        <p className="text-[12px] text-fg-muted mb-2.5">
          Showing <span className="font-semibold text-fg tabular-nums">{sorted.length}</span> of {customers.length}
          <button type="button" onClick={clearFilters} className="ml-2 text-brand-strong font-medium hover:underline">
            Clear
          </button>
        </p>
      )}

      {/* ── The list ─────────────────────────────────────────────────────────
          Four columns instead of seven. Email and phone moved under the
          contact's name, where they belong to a person rather than to a
          column of their own, and that took the table back inside the
          width of the page - the old one scrolled sideways on anything
          narrower than a desktop. ── */}
      <div className="card overflow-hidden">
        {state !== "ok" || sorted.length === 0 ? (
          <Placeholder state={state} error={error} filtering={filtering} onRetry={load} onClear={clearFilters} />
        ) : (
          <table className="w-full">
            <thead>
              <tr className="border-b border-line">
                <th className="text-left text-[11px] font-semibold text-fg-muted uppercase tracking-wider px-5 py-3">
                  Account
                </th>
                <th className="text-left text-[11px] font-semibold text-fg-muted uppercase tracking-wider px-5 py-3 hidden md:table-cell">
                  Contact
                </th>
                {canSeeBilling && (
                  <th className="text-right text-[11px] font-semibold text-fg-muted uppercase tracking-wider px-5 py-3 whitespace-nowrap">
                    Balance
                  </th>
                )}
                <th className="text-right text-[11px] font-semibold text-fg-muted uppercase tracking-wider px-5 py-3">
                  Status
                </th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((c) => {
                const key = customerStatusKey(c.status);
                const cfg = STATUS_CONFIG[key];
                const owed = balanceAmount(c.balance);
                const linked = linkedIds.has(c.id);
                return (
                  <tr
                    key={`${c.id}-${c.parentId}`}
                    className="group border-b border-line-soft last:border-0 hover:bg-surface-2 transition-colors"
                  >
                    <td className="px-5 py-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <CustomerLogo
                          customerId={c.id}
                          company={c.company}
                          variant="mark"
                          className="w-9 h-9 rounded-[10px]"
                          muted={key === "terminated"}
                          fallback={
                            <span
                              className={`w-9 h-9 rounded-[10px] flex items-center justify-center shrink-0 text-[12px] font-bold ${
                                key === "terminated" ? "bg-fill text-fg-muted" : "bg-brand-tint text-brand-strong"
                              }`}
                              aria-hidden
                            >
                              {initials(c.company)}
                            </span>
                          }
                        />
                        <div className="min-w-0">
                          <Link
                            href={`/customers/${c.id}`}
                            className="text-[14px] font-semibold text-fg hover:text-brand-strong truncate block"
                          >
                            {c.company || "-"}
                          </Link>
                          <p className="text-[12.5px] text-fg-muted truncate md:hidden">{c.contact || "No contact"}</p>
                        </div>
                        {linked && (
                          <span data-tip="UniFi site linked" className="shrink-0 text-ink-green">
                            <Wifi className="w-3.5 h-3.5" />
                          </span>
                        )}
                      </div>
                    </td>

                    <td className="px-5 py-3 hidden md:table-cell">
                      <p className="text-sm text-fg truncate">{c.contact || "-"}</p>
                      <div className="flex items-center gap-3 mt-0.5 text-[12.5px] text-fg-muted">
                        {c.email && (
                          <span className="inline-flex items-center gap-1 min-w-0">
                            <span className="truncate max-w-56">{c.email}</span>
                            <span className="opacity-0 group-hover:opacity-100 transition-opacity">
                              <CopyButton value={c.email} label="email" />
                            </span>
                          </span>
                        )}
                        {c.phone && (
                          <span className="inline-flex items-center gap-1 shrink-0">
                            {formatPhone(c.phone)}
                            <span className="opacity-0 group-hover:opacity-100 transition-opacity">
                              <CopyButton value={c.phone} label="phone" />
                            </span>
                          </span>
                        )}
                        {!c.email && !c.phone && <span>No contact details</span>}
                      </div>
                    </td>

                    {canSeeBilling && (
                      <td className="px-5 py-3 text-right whitespace-nowrap">
                        <p
                          className={`text-sm font-semibold tabular-nums ${owed > 0 ? "text-fg" : "text-fg-muted"}`}
                        >
                          {c.balance || "-"}
                        </p>
                        {/* Every bar measured against the largest balance on
                            the account list, so the row that carries the debt
                            is visible without reading each figure. */}
                        {owed > 0 && maxBalance > 0 && (
                          <span className="mt-1 ml-auto block h-1 w-20 rounded-full bg-fill overflow-hidden">
                            <span
                              className="block h-full bg-brand rounded-full"
                              style={{ width: `${Math.max(4, (owed / maxBalance) * 100)}%` }}
                            />
                          </span>
                        )}
                        {c.creditLimit && (
                          <p className="text-[11px] text-fg-muted tabular-nums mt-1">limit {c.creditLimit}</p>
                        )}
                      </td>
                    )}

                    <td className="px-5 py-3">
                      <div className="flex items-center justify-end gap-2">
                        <span className={cfg.badge}>{c.status || cfg.label}</span>
                        <Link
                          href={`/customers/${c.id}`}
                          aria-label={`Open ${c.company}`}
                          className="text-fg-subtle group-hover:text-fg-muted transition-colors"
                        >
                          <ChevronRight className="w-4 h-4" />
                        </Link>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

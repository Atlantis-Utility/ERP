"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import {
  Wifi,
  AlertTriangle,
  CheckCircle,
  RefreshCw,
  DollarSign,
  Briefcase,
  ArrowRight,
} from "lucide-react";
import { useAuth } from "@/lib/auth-context";
import { canSeeWidget } from "@/lib/dashboard-widgets";
import { NAV_PAGES } from "@/lib/nav-pages";
import LeadsProgress from "@/components/dashboard/LeadsProgress";
import MyCampaigns from "@/components/dashboard/MyCampaigns";
import CallsToday from "@/components/dashboard/CallsToday";
import TimeClock from "@/components/dashboard/TimeClock";
import MyWork from "@/components/dashboard/MyWork";
import TodaySchedule from "@/components/dashboard/TodaySchedule";
import Panel, { PanelEmpty } from "@/components/dashboard/Panel";
import ReceivablesAging from "@/components/dashboard/ReceivablesAging";
import DueProfile from "@/components/dashboard/DueProfile";
import ProjectMix from "@/components/dashboard/ProjectMix";
import IspLogo from "@/components/unifi/IspLogo";
import PersonAvatar from "@/components/ui/PersonAvatar";
import type { UiEnrichedSite } from "@/lib/unifi";
import { addNotification } from "@/lib/notifications";
import { subscribeProjects } from "@/lib/db/projects";
import type { Project } from "@/lib/mock-projects";
import { subscribeTasks } from "@/lib/db/tasks";
import { useVisibility } from "@/lib/visibility";
import type { KanbanCard } from "@/components/tasks/AddTaskDrawer";
import type { PortalCustomer } from "@/lib/ringlogix-portal";
import { balanceAmount } from "@/lib/customer-status";

/**
 * The dashboard: the day in four numbers, your own work, and the few
 * things across the business that need somebody.
 *
 *  ┌ Focus (ink card): greeting + four numbers                    ┐
 *  ├ Your work (tabs: tickets & tasks, today, leads, campaigns) ┤ ┌ Time clock / calls ┐
 *  │                                                            │ ├ Sites needing you  ┤
 *  │                                                            │ ├ Past due           ┤
 *
 * Laid out like the portal's dashboard (../SMS) and at its type scale.
 * It used to carry a project timeline chart, an activity feed and three
 * analysis charts as well; the feed is the bell in the top bar, and the
 * charts are what the Billing, Projects and Reports pages are for. What
 * stays is what somebody acts on today.
 */

/** The tabs in the work card, in the order of a day. */
const WORK_TABS = ["work", "schedule", "leads", "campaigns"] as const;
type WorkTab = (typeof WORK_TABS)[number];
const WORK_TAB_LABELS: Record<WorkTab, string> = {
  work: "Tickets & Tasks",
  schedule: "Today",
  leads: "Leads",
  campaigns: "Campaigns",
};

/**
 * One customer's arrears, as /api/ringlogix/invoices works them out.
 *
 * Only the fields this page draws - the route's own shape is wider, and
 * importing it would pull the portal reader into a client bundle.
 */
interface DashArrears {
  customerId: string;
  customer: string;
  owed: number;
  daysOverdue: number;
  unpaid: { number: number }[];
}

interface UnifiSummary {
  total: number;
  online: number;
  offline: number;
  alerts: number;
  problemSites: UiEnrichedSite[];
}

function greetingPrefix(): string {
  const h = new Date().getHours();
  if (h < 12) return "Good morning";
  if (h < 17) return "Good afternoon";
  return "Good evening";
}

function deriveUnifiSummary(sites: UiEnrichedSite[]): UnifiSummary {
  return {
    total: sites.length,
    online: sites.filter((s) => s.connected).length,
    offline: sites.filter((s) => !s.connected).length,
    alerts: sites.reduce((n, s) => n + s.statistics.counts.criticalNotification, 0),
    problemSites: sites.filter((s) => !s.connected || s.statistics.counts.criticalNotification > 0).slice(0, 5),
  };
}

/** Whole-days between today and a date string, rounded up so "tomorrow" reads as 1, not 0.9. */
function daysUntil(dateStr: string): number {
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  const d = new Date(dateStr.split("T")[0] + "T00:00:00");
  return Math.ceil((d.getTime() - now.getTime()) / 86_400_000);
}

const money = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

export default function DashboardPage() {
  const { authUser } = useAuth();
  const { isMyTask } = useVisibility();
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [spinning, setSpinning] = useState(false);
  const [unifi, setUnifi] = useState<UnifiSummary>({ total: 0, online: 0, offline: 0, alerts: 0, problemSites: [] });
  const [projects, setProjects] = useState<Project[]>([]);
  const [cards, setCards] = useState<KanbanCard[]>([]);
  const [customers, setCustomers] = useState<PortalCustomer[]>([]);
  const [arrears, setArrears] = useState<DashArrears[]>([]);
  const [hasInvoices, setHasInvoices] = useState(false);
  const [tab, setTab] = useState<WorkTab>("work");

  // Which panels this person is allowed (lib/dashboard-widgets.ts). An
  // administrator gets all of them; everybody else gets their own day until
  // somebody widens it on the Employees page.
  const shows = (key: string) => canSeeWidget(key, authUser?.dashboardWidgets);
  const showsBilling = canSeeWidget("billing", authUser?.dashboardWidgets);
  const holdsPage = (href: string) => !authUser?.access || authUser.access.includes(href);
  const tabs = WORK_TABS.filter((t) => shows(t));
  // The open tab has to be one they hold, or the card would be blank.
  const openTab: WorkTab = tabs.includes(tab) ? tab : (tabs[0] ?? "schedule");
  const rail = (["timeclock", "calls", "network", "billing"] as const).filter((k) => shows(k));
  // "Nothing granted" is about the grants, not about today's figures: a
  // chart that happens to be empty this morning is still something an
  // administrator gave this person, so it must not trip the empty state.
  const nothingGranted =
    tabs.length === 0 &&
    rail.length === 0 &&
    !shows("kpis") &&
    !shows("aging") &&
    !shows("due") &&
    !shows("mix");
  const myPages = NAV_PAGES.filter(
    (p) => p.href !== "/" && (!authUser?.access || authUser.access.includes(p.href)),
  ).slice(0, 8);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setSpinning(true);
    try {
      const sitesJson = await fetch("/api/unifi/sites").then((r) => r.json());
      const sites: UiEnrichedSite[] = sitesJson?.data ?? [];

      setUnifi(deriveUnifiSummary(sites));
      try {
        localStorage.setItem("sc:sites", JSON.stringify(sites));
      } catch {}

      // Detect offline ↔ online transitions
      const prevOfflineRaw = localStorage.getItem("dashboard_last_offline_sites");
      const prevOffline: Set<string> = new Set(prevOfflineRaw ? JSON.parse(prevOfflineRaw) : []);

      sites
        .filter((s) => !s.connected)
        .forEach((site) => {
          if (!prevOffline.has(site.siteId)) {
            addNotification({
              prefId: "n-6",
              icon: "network",
              title: "Site went offline",
              body: site.displayName + (site.ispName ? ` · ${site.ispName}` : ""),
              href: `/sites/${site.siteId}`,
            });
          }
        });

      // Site came back online
      sites
        .filter((s) => s.connected && prevOffline.has(s.siteId))
        .forEach((site) => {
          addNotification({
            prefId: "n-6",
            icon: "network",
            title: "Site back online",
            body: site.displayName + (site.ispName ? ` · ${site.ispName}` : ""),
            href: `/sites/${site.siteId}`,
          });
        });

      localStorage.setItem(
        "dashboard_last_offline_sites",
        JSON.stringify(sites.filter((s) => !s.connected).map((s) => s.siteId)),
      );

      // Detect packet loss (new sites only)
      const prevPLRaw = localStorage.getItem("dashboard_last_packetloss_sites");
      const prevPL: Set<string> = new Set(prevPLRaw ? JSON.parse(prevPLRaw) : []);
      const plSites = sites.filter((s) => s.internetIssues.some((p) => p.packetLoss));
      plSites.forEach((site) => {
        if (!prevPL.has(site.siteId)) {
          addNotification({
            prefId: "n-6",
            icon: "network",
            title: "Packet loss detected",
            body: site.displayName + (site.ispName ? ` · ${site.ispName}` : ""),
            href: `/sites/${site.siteId}`,
          });
        }
      });
      localStorage.setItem("dashboard_last_packetloss_sites", JSON.stringify(plSites.map((s) => s.siteId)));

      // Detect high latency (new sites only)
      const prevHLRaw = localStorage.getItem("dashboard_last_highlat_sites");
      const prevHL: Set<string> = new Set(prevHLRaw ? JSON.parse(prevHLRaw) : []);
      const hlSites = sites.filter((s) => s.internetIssues.some((p) => p.highLatency));
      hlSites.forEach((site) => {
        if (!prevHL.has(site.siteId)) {
          const hlPeriods = site.internetIssues.filter((p) => p.highLatency);
          const maxMs = Math.max(...hlPeriods.map((p) => p.latencyMaxMs ?? 0));
          const avgMs = Math.round(hlPeriods.reduce((s, p) => s + (p.latencyAvgMs ?? 0), 0) / hlPeriods.length);
          addNotification({
            prefId: "n-6",
            icon: "network",
            title: "High latency detected",
            body: `${site.displayName}${maxMs > 0 ? ` · avg ${avgMs}ms, max ${maxMs}ms` : ""}${site.ispName ? ` · ${site.ispName}` : ""}`,
            href: `/sites/${site.siteId}`,
          });
        }
      });
      localStorage.setItem("dashboard_last_highlat_sites", JSON.stringify(hlSites.map((s) => s.siteId)));

      // Detect sites with new critical alerts and fire notifications
      const prevAlertRaw = localStorage.getItem("dashboard_last_alert_sites");
      const prevAlert: Set<string> = new Set(prevAlertRaw ? JSON.parse(prevAlertRaw) : []);
      sites
        .filter((s) => s.statistics.counts.criticalNotification > 0)
        .forEach((site) => {
          if (!prevAlert.has(site.siteId)) {
            addNotification({
              prefId: "n-7",
              icon: "network",
              title: "Site has active alerts",
              body: `${site.displayName} · ${site.statistics.counts.criticalNotification} critical alert${site.statistics.counts.criticalNotification > 1 ? "s" : ""}`,
              href: `/alerts`,
            });
          }
        });
      localStorage.setItem(
        "dashboard_last_alert_sites",
        JSON.stringify(sites.filter((s) => s.statistics.counts.criticalNotification > 0).map((s) => s.siteId)),
      );
      // No refresh here: anything raised above dispatched
      // "app-notification", which the panel's own effect listens for.

      setLastUpdated(new Date());
    } catch {
      // silently fail, sections show what they can
    } finally {
      setLoading(false);
      setSpinning(false);
    }
  }, []);

  useEffect(() => {
    // Paint instantly from whatever DataPreloader (or a prior visit) already
    // cached, then refresh silently in the background.
    let hasCache = false;
    try {
      const cached = localStorage.getItem("sc:sites");
      if (cached) {
        setUnifi(deriveUnifiSummary(JSON.parse(cached)));
        setLoading(false);
        hasCache = true;
      }
    } catch {}
    load(hasCache);
    const iv = setInterval(() => load(true), 60_000);
    return () => clearInterval(iv);
  }, [load]);

  // Projects, for deadlines.
  useEffect(() => {
    try {
      const c = localStorage.getItem("sc:projects");
      if (c) setProjects(JSON.parse(c));
    } catch {}
    return subscribeProjects((ps) => {
      setProjects(ps);
      try {
        localStorage.setItem("sc:projects", JSON.stringify(ps));
      } catch {}
    });
  }, []);

  // Tasks and meetings, for today's schedule.
  useEffect(() => {
    try {
      const c = localStorage.getItem("sc:tasks");
      if (c) setCards(JSON.parse(c));
    } catch {}
    return subscribeTasks((cs) => {
      setCards(cs);
      try {
        localStorage.setItem("sc:tasks", JSON.stringify(cs));
      } catch {}
    });
  }, []);

  // Customers, for names and the balance fallback.
  useEffect(() => {
    try {
      const c = localStorage.getItem("sc:customers");
      if (c) setCustomers(JSON.parse(c));
    } catch {}
    fetch("/api/ringlogix/customers")
      .then(async (r) => {
        if (!r.ok) return;
        const data = await r.json();
        const arr: PortalCustomer[] = Array.isArray(data) ? data : [];
        setCustomers(arr);
        try {
          localStorage.setItem("sc:customers", JSON.stringify(arr));
        } catch {}
      })
      .catch(() => {});
  }, []);

  // Who is actually behind, from the invoices rather than the balance: the
  // balance counts an invoice raised four days ago that isn't due for
  // another twenty-six. Behind the billing page option, so a 403 here is
  // normal and the panel falls back to balances, saying which it shows.
  useEffect(() => {
    if (!showsBilling) return;
    let cancelled = false;
    fetch("/api/ringlogix/invoices")
      .then(async (r) => {
        if (cancelled || !r.ok) return;
        const data = await r.json();
        if (cancelled) return;
        setArrears(Array.isArray(data.arrears) ? data.arrears : []);
        setHasInvoices(true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [showsBilling]);

  const today = new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });

  const dated = projects
    .filter((p) => p.status !== "completed" && !p.deadlineTbd && p.deadline)
    .map((p) => ({ ...p, daysLeft: daysUntil(p.deadline) }));
  const overdueProjects = dated.filter((p) => p.daysLeft < 0);
  const dueThisWeek = dated.filter((p) => p.daysLeft >= 0 && p.daysLeft <= 7);

  // Today's schedule is a personal panel, so this is "mine" rather than the
  // board's wider rule: assigned to me, raised by me, or shared with me, and
  // not widened by being an administrator.
  const visibleCards = cards.filter((c) => isMyTask(c));

  const unpaidCustomers = customers
    .map((c) => ({ ...c, owed: balanceAmount(c.balance) }))
    .filter((c) => c.owed > 0)
    .sort((a, b) => b.owed - a.owed);

  // Past due is the part worth a phone call: an invoice whose due date has
  // been and gone. The portal renames a closed account with "-old000", and
  // the customer list still has the name a person would recognise.
  const nameById = new Map(customers.map((c) => [c.id, c.company]));
  const pastDue = arrears
    .filter((a) => a.daysOverdue > 0)
    .map((a) => ({ ...a, customer: nameById.get(a.customerId) ?? a.customer }))
    .sort((a, b) => b.owed - a.owed);
  const pastDueOwed = pastDue.reduce((s, a) => s + a.owed, 0);
  const unpaidOwed = unpaidCustomers.reduce((s, c) => s + c.owed, 0);

  const facts = [
    { key: "overdue", label: "Overdue projects", value: overdueProjects.length, href: "/projects", warn: true },
    { key: "deadlines", label: "Due this week", value: dueThisWeek.length, href: "/projects", warn: false },
    hasInvoices
      ? { key: "pastdue", label: "Customers past due", value: pastDue.length, href: "/billing", warn: true }
      : { key: "pastdue", label: "Customers owing", value: unpaidCustomers.length, href: "/customers", warn: true },
    { key: "offline", label: "Sites offline", value: unifi.offline, href: "/sites", warn: true },
  ].filter((f) => shows(`kpi-${f.key}`));

  const workCard = tabs.length > 0 && (
    <section className="card rounded-[18px] overflow-hidden flex flex-col min-h-96">
      <header className="flex items-center justify-between gap-3 pl-5 pr-3 h-14 border-b border-line-soft shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="w-7 h-7 rounded-full flex items-center justify-center shrink-0 bg-fill-strong text-fg">
            <Briefcase className="w-3.5 h-3.5" />
          </span>
          <h2 className="font-display text-[15px] font-bold tracking-[-0.02em] text-fg">Your work</h2>
        </div>
        {tabs.length > 1 && (
          <div className="flex gap-1.5 overflow-x-auto scrollbar-none [&::-webkit-scrollbar]:hidden">
            {tabs.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTab(t)}
                aria-pressed={openTab === t}
                className={`inline-flex items-center h-8 px-3.5 rounded-full text-[13px] font-semibold whitespace-nowrap transition-colors ${
                  openTab === t ? "bg-fg text-surface" : "bg-surface-3 text-fg-muted hover:text-fg"
                }`}
              >
                {WORK_TAB_LABELS[t]}
              </button>
            ))}
          </div>
        )}
      </header>
      <div className="flex-1 min-h-0">
        {openTab === "work" ? (
          <MyWork tickets={holdsPage("/tickets")} tasks={holdsPage("/tasks")} />
        ) : openTab === "leads" ? (
          <LeadsProgress />
        ) : openTab === "campaigns" ? (
          <MyCampaigns />
        ) : (
          <div className="p-5">
            <TodaySchedule cards={visibleCards} />
          </div>
        )}
      </div>
    </section>
  );

  const railCards = (
    <>
      {shows("timeclock") && <TimeClock />}
      {shows("calls") && <CallsToday />}

      {shows("network") && (
        <Panel
          title="Sites needing you"
          icon={Wifi}
          tone="bg-tint-blue text-ink-blue"
          count={unifi.offline + unifi.problemSites.filter((s) => s.connected).length}
          href={unifi.problemSites.length ? "/alerts" : "/sites"}
          hrefLabel={unifi.problemSites.length ? "Alerts" : "All sites"}
        >
          {loading ? (
            <div className="divide-y divide-line-soft">
              {[0, 1, 2].map((i) => (
                <div key={i} className="flex items-center gap-3 px-5 py-3">
                  <span className="w-2 h-2 rounded-full bg-surface-3" />
                  <span className="h-3 w-40 rounded bg-surface-3 animate-pulse" />
                </div>
              ))}
            </div>
          ) : unifi.problemSites.length === 0 ? (
            <PanelEmpty icon={CheckCircle} good text={`All ${unifi.total} sites are healthy`} />
          ) : (
            <ul className="divide-y divide-line-soft">
              {unifi.problemSites.map((site) => (
                <li key={site.siteId}>
                  <Link
                    href={`/sites/${site.siteId}`}
                    className="flex items-center gap-3 px-5 py-3 hover:bg-surface-2 transition-colors"
                  >
                    <span className={`w-2 h-2 rounded-full shrink-0 ${site.connected ? "bg-ink-amber" : "bg-ink-rose"}`} />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold text-fg truncate">{site.displayName}</span>
                      <span className="flex items-center gap-1.5 text-[12.5px] text-fg-muted truncate">
                        {site.ispName && <IspLogo ispName={site.ispName} size={12} />}
                        {site.ispName || "No ISP on file"}
                      </span>
                    </span>
                    {site.connected ? (
                      <span className="badge badge-amber shrink-0">
                        <AlertTriangle className="w-3 h-3" />
                        {site.statistics.counts.criticalNotification}
                      </span>
                    ) : (
                      <span className="badge badge-rose shrink-0">Offline</span>
                    )}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      )}

      {shows("billing") && (
        <Panel
          title={hasInvoices ? "Past due" : "Owing money"}
          icon={DollarSign}
          tone="bg-tint-rose text-ink-rose"
          count={hasInvoices ? pastDue.length : unpaidCustomers.length}
          href={hasInvoices ? "/billing" : "/customers"}
          hrefLabel={hasInvoices ? "Receivables" : "Customers"}
        >
          {hasInvoices ? (
            pastDue.length === 0 ? (
              <PanelEmpty icon={CheckCircle} good text="Nobody is past due" />
            ) : (
              <>
                <p className="px-5 pt-3 text-[12px] text-fg-muted">
                  <span className="font-semibold text-fg tabular-nums">{money(pastDueOwed)}</span> past due across{" "}
                  {pastDue.length} customer{pastDue.length === 1 ? "" : "s"}
                </p>
                <ul className="divide-y divide-line-soft">
                  {pastDue.slice(0, 5).map((a) => (
                    <li key={a.customerId}>
                      <Link
                        href={`/customers/${a.customerId}`}
                        className="flex items-center gap-3 px-5 py-3 hover:bg-surface-2 transition-colors"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-semibold text-fg truncate">{a.customer}</span>
                          <span className="block text-[12.5px] text-fg-muted truncate">
                            {a.daysOverdue} days late
                            {a.unpaid.length > 1 ? ` · ${a.unpaid.length} invoices` : ""}
                          </span>
                        </span>
                        <span
                          className={`text-sm font-semibold tabular-nums shrink-0 ${
                            a.daysOverdue > 60 ? "text-ink-rose" : "text-fg"
                          }`}
                        >
                          {money(a.owed)}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </>
            )
          ) : unpaidCustomers.length === 0 ? (
            <PanelEmpty icon={CheckCircle} good text="No outstanding balances" />
          ) : (
            <>
              <p className="px-5 pt-3 text-[12px] text-fg-muted">
                <span className="font-semibold text-fg tabular-nums">{money(unpaidOwed)}</span> on the books across{" "}
                {unpaidCustomers.length} account{unpaidCustomers.length === 1 ? "" : "s"}
              </p>
              <ul className="divide-y divide-line-soft">
              {unpaidCustomers.slice(0, 5).map((c) => (
                <li key={`${c.id}-${c.parentId}`}>
                  <Link
                    href={`/customers/${c.id}`}
                    className="flex items-center gap-3 px-5 py-3 hover:bg-surface-2 transition-colors"
                  >
                    <span className="min-w-0 flex-1 text-sm font-semibold text-fg truncate">{c.company}</span>
                    <span className="text-sm font-semibold tabular-nums text-fg shrink-0">{money(c.owed)}</span>
                  </Link>
                </li>
              ))}
              </ul>
            </>
          )}
        </Panel>
      )}
    </>
  );

  // The figures that read better drawn than listed - each one only if it
  // has something to draw. A chart of nothing is worse than no chart: it
  // takes a third of a row to say "none", and three of them turn the foot
  // of the page into a wall of empty boxes. They come back by themselves
  // the moment there are figures in them.
  const dueItems = cards.map((c) => ({
    title: c.title,
    due: c.dueDateTbd ? "" : (c.dueDate ?? ""),
    done: c.column === "done",
  }));
  const weekAway = new Date();
  weekAway.setHours(0, 0, 0, 0);
  weekAway.setDate(weekAway.getDate() + 7);
  const horizon = weekAway.toISOString().slice(0, 10);
  const datedSoon = dueItems.filter((t) => !t.done && t.due && t.due <= horizon).length;

  // Count what the mix chart can actually draw, not how many project rows
  // exist: a status the chart has no segment for is not in its bar, so a
  // raw length of two can still be a chart of one.
  const mixable = projects.filter((p) =>
    ["on-hold", "active", "completed", "overdue"].includes(p.status),
  ).length;

  const charts = [
    shows("aging") && hasInvoices && pastDue.length > 0 ? (
      <ReceivablesAging key="aging" rows={pastDue} />
    ) : null,
    shows("due") && datedSoon > 0 ? <DueProfile key="due" items={dueItems} /> : null,
    shows("mix") && mixable > 1 ? <ProjectMix key="mix" projects={projects} /> : null,
  ].filter(Boolean);

  // The left column, top to bottom: what you are meant to be doing, then
  // the shapes. Keeping the charts in this column rather than in a band of
  // their own is what closes the gap that used to sit under the work card
  // whenever the rail ran longer than it did.
  const main =
    workCard || charts.length > 0 ? (
      <>
        {workCard}
        {charts.length > 0 && (
          <div
            className={`grid gap-5 items-start grid-cols-1 sm:grid-cols-2 ${
              charts.length > 2 ? "2xl:grid-cols-3" : ""
            }`}
          >
            {charts}
          </div>
        )}
      </>
    ) : null;

  return (
    <div className="space-y-5">
      {/* ── Focus: the ink card ── */}
      <section className="relative overflow-hidden rounded-[22px] ink-panel p-6 sm:p-7 flex flex-col gap-6">
        {/* Two soft lights in the corners, the brand orange and amber. */}
        <span aria-hidden className="pointer-events-none absolute -right-24 -bottom-32 w-[26rem] h-[26rem] rounded-full bg-brand/45 blur-[90px]" />
        <span aria-hidden className="pointer-events-none absolute -left-20 -top-28 w-72 h-72 rounded-full bg-ink-amber/25 blur-[80px]" />

        <div className="relative flex items-start justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <PersonAvatar
              name={authUser?.displayName ?? ""}
              email={authUser?.email ?? ""}
              size="lg"
              tip={false}
              className="ring-2 ring-surface/20"
            />
            <div className="min-w-0">
              <p className="text-[11.5px] font-bold uppercase tracking-[0.1em] text-surface/60">{today}</p>
              <h1 className="font-display text-[24px] sm:text-[28px] leading-[1.25] font-bold tracking-[-0.02em] text-surface break-words">
                {greetingPrefix()}
                {authUser?.displayName ? `, ${authUser.displayName.split(" ")[0]}` : ""}
              </h1>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {lastUpdated && (
              <span className="hidden sm:inline text-[12px] font-medium text-surface/55 tabular-nums">
                Updated {lastUpdated.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true })}
              </span>
            )}
            <button
              onClick={() => load(true)}
              data-tip="Refresh"
              aria-label="Refresh"
              className="w-9 h-9 rounded-full bg-surface/10 hover:bg-surface/20 border border-surface/15 text-surface flex items-center justify-center transition-colors"
            >
              <RefreshCw className={`w-4 h-4 ${spinning ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        {/* The day in four numbers. The label wears the same small-caps
            eyebrow as the date above it, so the card has one voice rather
            than two, and the number is the loudest thing in the strip. */}
        {shows("kpis") && facts.length > 0 && (
          <div className={`relative grid grid-cols-2 ${["sm:grid-cols-1", "sm:grid-cols-2", "sm:grid-cols-3", "sm:grid-cols-4"][facts.length - 1]} rounded-[14px] bg-surface/[0.07] border border-surface/10 overflow-hidden`}>
            {facts.map((f) => (
              <Link
                key={f.key}
                href={f.href}
                className="group px-4 sm:px-5 py-3.5 text-left min-w-0 ring-1 ring-inset ring-surface/[0.07] hover:bg-surface/[0.06] transition-colors"
              >
                <span className="flex items-center gap-1.5 min-w-0">
                  <span className="text-[11px] font-bold uppercase tracking-[0.09em] text-surface/55 truncate group-hover:text-surface/80 transition-colors">
                    {f.label}
                  </span>
                  <ArrowRight className="w-3 h-3 shrink-0 text-surface/0 group-hover:text-surface/55 transition-colors" />
                </span>
                {loading && f.key === "offline" ? (
                  <span className="block mt-2 h-[26px] w-12 rounded bg-surface/15 animate-pulse" />
                ) : (
                  <span
                    className={`block mt-1.5 font-display text-[28px] font-bold leading-none tabular-nums ${
                      f.warn && f.value > 0 ? "text-brand" : "text-surface"
                    }`}
                  >
                    {f.value}
                  </span>
                )}
              </Link>
            ))}
          </div>
        )}
      </section>

      {nothingGranted && (
        <div className="card rounded-[18px] px-6 py-10 text-center">
          <p className="font-display text-[15px] font-bold text-fg mb-1">Nothing on your dashboard yet</p>
          <p className="text-[12.5px] text-fg-muted max-w-sm mx-auto">
            An administrator decides which panels appear here. Until then, here&apos;s what you can open.
          </p>
          {myPages.length > 0 && (
            <div className="flex flex-wrap items-center justify-center gap-2 mt-5">
              {myPages.map((p) => (
                <Link key={p.href} href={p.href} className="btn btn-secondary btn-sm">
                  {p.label}
                </Link>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ── The body: work on the left, what needs watching on the right ── */}
      {main && rail.length > 0 ? (
        <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_22rem] gap-5 items-start">
          <div className="space-y-5 min-w-0">{main}</div>
          <div className="space-y-5">{railCards}</div>
        </div>
      ) : main ? (
        <div className="space-y-5">{main}</div>
      ) : rail.length > 0 ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-5 items-start">{railCards}</div>
      ) : null}
    </div>
  );
}

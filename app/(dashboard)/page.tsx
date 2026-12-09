"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { useAuth } from "@/lib/auth-context";
import { canSeeWidget } from "@/lib/dashboard-widgets";
import { NAV_PAGES } from "@/lib/nav-pages";
import LeadsProgress from "@/components/dashboard/LeadsProgress";
import MyCampaigns from "@/components/dashboard/MyCampaigns";
import CallsToday from "@/components/dashboard/CallsToday";
import TimeClock from "@/components/dashboard/TimeClock";
import MyWork from "@/components/dashboard/MyWork";

/**
 * The panels that share the big left-hand card, in the order they appear.
 *
 * One card with tabs rather than a panel each: which of these somebody
 * holds varies from one person to the next, and a column of half-empty
 * cards reads worse than one card they can switch. The order is the order
 * of a day: what I'm working, then what's booked.
 */
const TOP_PANELS = ["timeline", "leads", "campaigns", "work", "schedule"] as const;
type TopPanel = (typeof TOP_PANELS)[number];
const TOP_PANEL_LABELS: Record<TopPanel, string> = {
  timeline: "Project Timeline",
  leads: "Leads Progress",
  campaigns: "My Campaigns",
  work: "Tickets & Tasks",
  schedule: "Today's Schedule",
};
import IspLogo from "@/components/unifi/IspLogo";
import {
  Wifi,
  AlertTriangle,
  CheckCircle,
  Phone,
  ArrowRight,
  RefreshCw,
  Users,
  FolderKanban,
  Settings,
  CalendarDays,
  CheckCheck,
  DollarSign,
  Bell,
} from "lucide-react";
import type { UiEnrichedSite } from "@/lib/unifi";
import { addNotification, getNotifications, markAllRead, type AppNotification } from "@/lib/notifications";
import { subscribeProjects } from "@/lib/db/projects";
import type { Project } from "@/lib/mock-projects";
import { subscribeTasks } from "@/lib/db/tasks";
import { useVisibility } from "@/lib/visibility";
import type { KanbanCard } from "@/components/tasks/AddTaskDrawer";
import type { PortalCustomer } from "@/lib/ringlogix-portal";
import { balanceAmount } from "@/lib/customer-status";
import Select from "@/components/ui/Select";
import ProjectTimelineChart, { TIMELINE_SERIES } from "@/components/dashboard/ProjectTimelineChart";
import TodaySchedule from "@/components/dashboard/TodaySchedule";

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

const TIMELINE_RANGE_OPTIONS = [
  { value: "today", label: "Today" },
  { value: "week", label: "This Week" },
  { value: "month", label: "This Month" },
  { value: "3", label: "Next 3 Months" },
  { value: "6", label: "Next 6 Months" },
];

// ── Types ─────────────────────────────────────────────────────────────────────

interface UnifiSummary {
  total: number;
  online: number;
  offline: number;
  alerts: number;
  devicesOnline: number;
  devicesOffline: number;
  problemSites: UiEnrichedSite[];
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function timeAgo(t: string | undefined | null): string {
  if (!t) return "-";
  const m = Math.floor((Date.now() - new Date(t).getTime()) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function greetingPrefix(): string {
  const h = new Date().getHours();
  if (h < 12) return "Good morning";
  if (h < 17) return "Good afternoon";
  return "Good evening";
}

// ── Notification Panel ────────────────────────────────────────────────────────

function notifIconEl(icon: AppNotification["icon"]) {
  const cls = "w-3.5 h-3.5 text-[#666]";
  switch (icon) {
    case "user":
      return <Users className={cls} />;
    case "project":
      return <FolderKanban className={cls} />;
    case "network":
      return <Wifi className="w-3.5 h-3.5 text-[#d97706]" />;
    case "phone":
      return <Phone className={cls} />;
    case "system":
      return <Settings className={cls} />;
    case "leave":
      return <CalendarDays className={cls} />;
    default:
      return <CheckCircle className={cls} />;
  }
}

function NotificationPanel({ notifs, onMarkAllRead }: { notifs: AppNotification[]; onMarkAllRead: () => void }) {
  const unread = notifs.filter((n) => !n.read).length;

  return (
    <div className="flex flex-col h-full bg-white border border-[#eaeaea] rounded-xl overflow-hidden">
      <div className="flex items-center justify-between px-5 py-4 border-b border-[#f4f4f4] shrink-0">
        <div className="flex items-center gap-2.5">
          <div className="p-1.5 rounded-lg bg-[#fafafa] border border-[#f0f0f0]">
            <Bell className="w-3.5 h-3.5 text-[#666]" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <p className="text-sm font-semibold text-[#0a0a0a]">Notifications</p>
              {unread > 0 && (
                <span className="bg-[#0a0a0a] text-white text-[9px] font-bold px-1.5 py-0.5 rounded-full leading-none">
                  {unread}
                </span>
              )}
            </div>
            <p className="text-[10px] text-[#999]">Recent activity</p>
          </div>
        </div>
        {unread > 0 && (
          <button
            onClick={onMarkAllRead}
            className="flex items-center gap-1 text-[10px] font-medium text-[#666] hover:text-[#0a0a0a] transition-colors shrink-0"
          >
            <CheckCheck className="w-3 h-3" /> Mark all read
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto divide-y divide-[#f8f8f8]">
        {notifs.length === 0 ? (
          <div className="px-5 py-10 text-center">
            <CheckCircle className="w-5 h-5 text-[#ddd] mx-auto mb-2" />
            <p className="text-xs text-[#999]">No notifications yet</p>
            <p className="text-[10px] text-[#bbb] mt-1">
              Activity from employees, projects, and network will appear here
            </p>
          </div>
        ) : (
          notifs.slice(0, 30).map((n) => {
            const row = (
              <div
                className={`flex items-start gap-3 px-4 py-3.5 transition-colors hover:bg-[#fafafa] ${!n.read ? "bg-[#fafafa]" : ""}`}
              >
                <div className="p-1.5 rounded-lg bg-white border border-[#eaeaea] shrink-0 mt-0.5">
                  {notifIconEl(n.icon)}
                </div>
                <div className="flex-1 min-w-0">
                  <p
                    className={`text-xs leading-snug truncate ${!n.read ? "font-semibold text-[#0a0a0a]" : "font-medium text-[#444]"}`}
                  >
                    {n.title}
                  </p>
                  <p className="text-[10px] text-[#999] mt-0.5 truncate">{n.body}</p>
                  <p className="text-[10px] text-[#bbb] mt-0.5">{timeAgo(n.timestamp)}</p>
                </div>
                {!n.read && <span className="w-1.5 h-1.5 rounded-full bg-[#0a0a0a] shrink-0 mt-1.5" />}
              </div>
            );
            return n.href ? (
              <Link key={n.id} href={n.href}>
                {row}
              </Link>
            ) : (
              <div key={n.id}>{row}</div>
            );
          })
        )}
      </div>
      <div className="border-t border-[#f4f4f4] px-4 py-3 shrink-0">
        <Link
          href="/logs?filter=notifications"
          className="flex items-center justify-center gap-1.5 text-xs font-medium text-[#666] hover:text-[#0a0a0a] transition-colors"
        >
          View all notifications <ArrowRight className="w-3 h-3" />
        </Link>
      </div>
    </div>
  );
}

function deriveUnifiSummary(sites: UiEnrichedSite[]): UnifiSummary {
  return {
    total: sites.length,
    online: sites.filter((s) => s.connected).length,
    offline: sites.filter((s) => !s.connected).length,
    alerts: sites.reduce((n, s) => n + s.statistics.counts.criticalNotification, 0),
    devicesOnline: sites.reduce((n, s) => n + s.statistics.counts.totalDevice - s.statistics.counts.offlineDevice, 0),
    devicesOffline: sites.reduce((n, s) => n + s.statistics.counts.offlineDevice, 0),
    problemSites: sites.filter((s) => !s.connected || s.statistics.counts.criticalNotification > 0).slice(0, 5),
  };
}

// ── Business / decision-making helpers ───────────────────────────────────────

/** Whole-days between today and a date string, rounded up so "tomorrow" reads as 1, not 0.9. */
function daysUntil(dateStr: string): number {
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  const d = new Date(dateStr.split("T")[0] + "T00:00:00");
  return Math.ceil((d.getTime() - now.getTime()) / 86_400_000);
}

// ── Main Page ─────────────────────────────────────────────────────────────────

export default function DashboardPage() {
  const { authUser } = useAuth();
  const { isMine } = useVisibility();
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [spinning, setSpinning] = useState(false);
  const [appNotifs, setAppNotifs] = useState<AppNotification[]>([]);

  const [unifi, setUnifi] = useState<UnifiSummary>({
    total: 0,
    online: 0,
    offline: 0,
    alerts: 0,
    devicesOnline: 0,
    devicesOffline: 0,
    problemSites: [],
  });

  const [projects, setProjects] = useState<Project[]>([]);
  const [cards, setCards] = useState<KanbanCard[]>([]);
  const [customers, setCustomers] = useState<PortalCustomer[]>([]);
  const [arrears, setArrears] = useState<DashArrears[]>([]);
  const [hasInvoices, setHasInvoices] = useState(false);
  const [timelineRange, setTimelineRange] = useState<"today" | "week" | "month" | "3" | "6">("6");
  // Which panels this person is allowed (lib/dashboard-widgets.ts). An
  // administrator gets all of them; everybody else gets their own day until
  // somebody widens it on the Employees page.
  const shows = (key: string) => canSeeWidget(key, authUser?.dashboardWidgets);
  // Pulled out as a value rather than called inside the effect, so the
  // dependency is something React can compare.
  const showsBilling = canSeeWidget("billing", authUser?.dashboardWidgets);
  const holdsPage = (href: string) => !authUser?.access || authUser.access.includes(href);
  const [topPanelTab, setTopPanelTab] = useState<TopPanel>("timeline");
  // The tabs are whatever they hold, in a fixed order, and the open one has
  // to be among them: defaulting to the timeline and then hiding it would
  // leave the panel blank, which is what a caller with no projects saw.
  const panelTabs = TOP_PANELS.filter((t) => shows(t));
  // The layout follows what's actually shown, so no combination leaves a
  // hole: the tabbed card takes the full width when nothing sits beside
  // it, and the row of cards below is as many columns as it has cards.
  const bottomCards = ["timeclock", "calls", "network", "billing"].filter((k) => shows(k));
  // Every panel off, which is a page with a greeting and a void under it.
  const nothingGranted = panelTabs.length === 0 && bottomCards.length === 0 && !shows("activity") && !shows("kpis");
  const myPages = NAV_PAGES.filter(
    (p) => p.href !== "/" && (!authUser?.access || authUser.access.includes(p.href)),
  ).slice(0, 8);
  const bottomGrid =
    bottomCards.length >= 3 ? "lg:grid-cols-3" : bottomCards.length === 2 ? "lg:grid-cols-2" : "lg:grid-cols-1";
  const panelTab: TopPanel = panelTabs.includes(topPanelTab) ? topPanelTab : (panelTabs[0] ?? "schedule");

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
    // cached, then refresh silently in the background instead of blocking
    // the whole KPI strip on a fresh network round-trip.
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

  // Load notifications on mount and subscribe to live updates. Re-runs when
  // the grants change, since what's shown depends on them, and holds off
  // while they're still resolving rather than showing the lot for a frame.
  const notifAccess = authUser?.access;
  useEffect(() => {
    if (!authUser) return;
    setAppNotifs(getNotifications(notifAccess));
    function onNotif() {
      setAppNotifs(getNotifications(notifAccess));
    }
    window.addEventListener("app-notification", onNotif as EventListener);
    return () => window.removeEventListener("app-notification", onNotif as EventListener);
  }, [authUser, notifAccess]);

  // Projects, for upcoming/overdue deadline tracking
  useEffect(() => {
    try {
      const c = localStorage.getItem("sc:projects");
      if (c) setProjects(JSON.parse(c));
    } catch {}
    const unsub = subscribeProjects((ps) => {
      setProjects(ps);
      try {
        localStorage.setItem("sc:projects", JSON.stringify(ps));
      } catch {}
    });
    return unsub;
  }, []);

  // Tasks/meetings, for upcoming meeting tracking
  useEffect(() => {
    try {
      const c = localStorage.getItem("sc:tasks");
      if (c) setCards(JSON.parse(c));
    } catch {}
    const unsub = subscribeTasks((cs) => {
      setCards(cs);
      try {
        localStorage.setItem("sc:tasks", JSON.stringify(cs));
      } catch {}
    });
    return unsub;
  }, []);

  // Customers, for unpaid-balance tracking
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

  // Who is actually behind, from the invoices rather than the balance.
  //
  // The balance on the customer list is everything unsettled, including an
  // invoice raised four days ago that is not due for another twenty-six.
  // That made "unpaid customers" read as ninety-odd people and meant
  // nothing. An invoice knows its own due date, so this panel can say who
  // has missed one - and how many they have missed, which the balance
  // cannot say at all.
  //
  // Behind its own permission (the billing page option), so a 403 here is
  // normal rather than an error: the panel falls back to balances and says
  // which one it is showing.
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
    return () => { cancelled = true; };
  }, [showsBilling]);

  const today = new Date().toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
  });

  // Business KPIs derived from projects, meetings, and customer billing data
  const activeProjectsWithDays = projects
    .filter((p) => p.status !== "completed" && !p.deadlineTbd && p.deadline)
    .map((p) => ({ ...p, daysLeft: daysUntil(p.deadline) }));
  const overdueProjects = activeProjectsWithDays.filter((p) => p.daysLeft < 0).sort((a, b) => a.daysLeft - b.daysLeft);
  const upcomingDeadlines = activeProjectsWithDays
    .filter((p) => p.daysLeft >= 0 && p.daysLeft <= 7)
    .sort((a, b) => a.daysLeft - b.daysLeft);

  const todayStr = new Date().toISOString().slice(0, 10);
  // Record-level visibility, same rule as the task board: administrators see
  // everything, everyone else only what they're assigned to. Without this the
  // dashboard showed every employee's meetings and schedule to everyone,
  // regardless of the filtering on /tasks. The tasks table now enforces this
  // too, so for a member `cards` arrives pre-filtered, this keeps the
  // rendering honest for an admin-cached list and for project-derived cards.
  const visibleCards = cards.filter((c) => isMine(c.assignees));
  const todaysMeetings = visibleCards.filter(
    (c) => c.type === "meeting" && c.column !== "done" && c.meetingDate === todayStr,
  );

  const unpaidCustomers = customers
    .map((c) => ({ ...c, owed: balanceAmount(c.balance) }))
    .filter((c) => c.owed > 0)
    .sort((a, b) => b.owed - a.owed);
  const totalOwed = unpaidCustomers.reduce((s, c) => s + c.owed, 0);

  // Past due is the part worth a phone call: an invoice whose due date has
  // been and gone. Everything else in `arrears` is money we have billed and
  // are simply waiting on, which is not the same thing and should not be
  // counted as if it were.
  // The portal renames a closed account by appending "-old000" to it, and
  // that renamed version is what the invoice carries. The customer list
  // still has the name a person would recognise, so prefer it - the same
  // fix the month-end email makes (lib/invoice-report.ts).
  const nameById = new Map(customers.map((c) => [c.id, c.company]));
  const pastDue = arrears
    .filter((a) => a.daysOverdue > 0)
    .map((a) => ({ ...a, customer: nameById.get(a.customerId) ?? a.customer }))
    .sort((a, b) => b.owed - a.owed);
  const pastDueOwed = pastDue.reduce((s, a) => s + a.owed, 0);
  const worstDays = pastDue.reduce((n, a) => Math.max(n, a.daysOverdue), 0);
  const multiMonth = pastDue.filter((a) => a.unpaid.length > 1).length;

  // Same status colors used on the Projects page badges, kept in sync so a
  // color always means the same thing across the app.
  const projectStatusSlices = [
    { key: "active", label: "Active", count: projects.filter((p) => p.status === "active").length, color: "#818cf8" },
    {
      key: "completed",
      label: "Completed",
      count: projects.filter((p) => p.status === "completed").length,
      color: "#22c55e",
    },
    {
      key: "on-hold",
      label: "On Hold",
      count: projects.filter((p) => p.status === "on-hold").length,
      color: "#fbbf24",
    },
    {
      key: "overdue",
      label: "Overdue",
      count: projects.filter((p) => p.status === "overdue").length,
      color: "#fb923c",
    },
  ];

  // Project timeline, real deadlines bucketed by the selected range, never fabricated history
  const timelineMonths = (() => {
    const now = new Date();
    const validProjects = projects.filter((p) => !p.deadlineTbd && p.deadline);

    function emptyBucket(key: string, label: string) {
      return { key, label, active: 0, completed: 0, onHold: 0, overdue: 0 };
    }
    function tally(bucket: { active: number; completed: number; onHold: number; overdue: number }, status: string) {
      if (status === "active") bucket.active++;
      else if (status === "completed") bucket.completed++;
      else if (status === "on-hold") bucket.onHold++;
      else if (status === "overdue") bucket.overdue++;
    }

    if (timelineRange === "today" || timelineRange === "week") {
      const bucket = emptyBucket(timelineRange, timelineRange === "today" ? "Today" : "This Week");
      const maxDays = timelineRange === "today" ? 0 : 6;
      for (const p of validProjects) {
        const days = daysUntil(p.deadline);
        if (days >= 0 && days <= maxDays) tally(bucket, p.status);
      }
      return [bucket];
    }

    if (timelineRange === "month") {
      const bucket = emptyBucket(
        `${now.getFullYear()}-${now.getMonth()}`,
        now.toLocaleDateString("en-US", { month: "long" }),
      );
      for (const p of validProjects) {
        const d = new Date(p.deadline.split("T")[0] + "T00:00:00");
        if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth()) tally(bucket, p.status);
      }
      return [bucket];
    }

    const monthCount = Number(timelineRange);
    const months = Array.from({ length: monthCount }, (_, i) => {
      const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
      return emptyBucket(
        `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`,
        d.toLocaleDateString("en-US", { month: "short" }),
      );
    });
    const byKey = new Map(months.map((m) => [m.key, m]));
    for (const p of validProjects) {
      const d = new Date(p.deadline.split("T")[0] + "T00:00:00");
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      const bucket = byKey.get(key);
      if (bucket) tally(bucket, p.status);
    }
    return months;
  })();

  const kpiCards = [
    { key: "deadlines", label: "Deadlines This Week", value: upcomingDeadlines.length, href: "/projects" },
    { key: "overdue", label: "Overdue Projects", value: overdueProjects.length, href: "/projects" },
    // Past due once the invoices are in hand, because "unpaid" counted
    // every customer with an invoice raised this month - ninety-odd people,
    // most of whom owe nothing anyone would ring about.
    hasInvoices
      ? { key: "unpaid", label: "Past Due Customers", value: pastDue.length, href: "/billing" }
      : { key: "unpaid", label: "Unpaid Customers", value: unpaidCustomers.length, href: "/customers" },
    { key: "sitesOnline", label: "Sites Online", value: unifi.online, href: "/sites" },
    { key: "meetingsToday", label: "Meetings Today", value: todaysMeetings.length, href: "/tasks" },
  ];

  return (
    <div>
      {/* ── Page header ──────────────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-start justify-between gap-3 mb-4 shrink-0">
        <div>
          <h1 className="text-2xl font-semibold text-[#0a0a0a] leading-tight">
            {greetingPrefix()}
            {authUser?.displayName ? `, ${authUser.displayName.split(" ")[0]}` : ""}
          </h1>
          <p className="text-sm text-[#999] mt-1">{today}</p>
        </div>
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 text-xs text-[#bbb]">
            {lastUpdated && (
              <span>
                Updated {lastUpdated.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true })}
              </span>
            )}
            <button
              onClick={() => load(true)}
              className="p-1.5 rounded-lg border border-[#eaeaea] text-[#999] hover:text-[#0a0a0a] hover:border-[#ccc] transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${spinning ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>
      </div>

      {nothingGranted && (
        <div className="bg-white border border-[#eaeaea] rounded-xl px-6 py-10 text-center">
          <p className="text-sm font-semibold text-[#0a0a0a] mb-1">Nothing on your dashboard yet</p>
          <p className="text-xs text-[#999] max-w-sm mx-auto">
            An administrator decides which panels appear here. Until then, here&apos;s what you can open.
          </p>
          {myPages.length > 0 && (
            <div className="flex flex-wrap items-center justify-center gap-2 mt-5">
              {myPages.map((p) => (
                <Link
                  key={p.href}
                  href={p.href}
                  className="text-[13px] font-medium text-[#0a0a0a] border border-[#eaeaea] bg-white px-3 py-1.5 rounded-lg hover:bg-[#fafafa] transition-colors"
                >
                  {p.label}
                </Link>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ── KPI strip ─────────────────────────────────────────────────────────── */}
      {/* gap-px over the container's border colour draws the dividers, so they
          stay correct however the cells reflow across breakpoints. */}
      {shows("kpis") && (
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:flex lg:items-stretch gap-px bg-[#f4f4f4] border border-[#eaeaea] rounded-xl mb-4 overflow-hidden">
        {kpiCards.map((k) => (
          <Link
            key={k.key}
            href={k.href}
            className="bg-white px-4 py-4 lg:flex-1 lg:px-5 lg:py-5 hover:bg-[#fafafa] transition-colors last:col-span-2"
          >
            {loading ? (
              <div className="h-7 w-12 bg-[#f1f1f1] rounded animate-pulse mb-1.5" />
            ) : (
              <p className="text-2xl font-bold tabular-nums leading-none text-[#0a0a0a]">{k.value}</p>
            )}
            <p className="text-[11px] text-[#999] mt-1.5 font-medium uppercase tracking-wide">{k.label}</p>
          </Link>
        ))}
      </div>
      )}

      {/* ── Project Timeline / Today's Schedule · Recent Activity ────────────── */}
      {(panelTabs.length > 0 || shows("activity")) && (
      <div
        className={`grid grid-cols-1 lg:grid-cols-10 gap-4 mb-4 ${
          panelTabs.length > 0 && shows("activity") ? "lg:h-105" : ""
        }`}
      >
        {panelTabs.length > 0 && (
        <div
          className={`flex flex-col bg-white border border-[#eaeaea] rounded-xl overflow-hidden ${
            shows("activity") ? "lg:col-span-7 h-full" : "lg:col-span-10 lg:min-h-80"
          }`}
        >
          <div className="flex items-center justify-between gap-3 flex-wrap px-5 py-4 border-b border-[#f4f4f4] shrink-0">
            <div className="flex items-center gap-1 bg-[#f4f4f4] rounded-lg p-1 max-w-full overflow-x-auto scrollbar-none [&::-webkit-scrollbar]:hidden">
              {panelTabs.map((t) => (
                <button
                  key={t}
                  onClick={() => setTopPanelTab(t)}
                  className={`shrink-0 whitespace-nowrap px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                    panelTab === t ? "bg-white text-[#0a0a0a] shadow-sm" : "text-[#666] hover:text-[#0a0a0a]"
                  }`}
                >
                  {TOP_PANEL_LABELS[t]}
                </button>
              ))}
            </div>

            {panelTab === "timeline" ? (
              <div className="flex items-center gap-4 flex-wrap">
                <div className="flex items-center gap-3">
                  {TIMELINE_SERIES.map((s) => (
                    <div key={s.key} className="flex items-center gap-1.5">
                      <span className="w-1 h-3 rounded-full shrink-0" style={{ backgroundColor: s.color }} />
                      <span className="text-xs text-[#666]">{s.label}</span>
                    </div>
                  ))}
                </div>
                <div className="w-40">
                  <Select
                    value={timelineRange}
                    onChange={(v) => setTimelineRange(v as "today" | "week" | "month" | "3" | "6")}
                    options={TIMELINE_RANGE_OPTIONS}
                  />
                </div>
              </div>
            ) : panelTab === "schedule" ? (
              <Link
                href="/tasks"
                className="flex items-center gap-1 text-xs text-[#666] hover:text-[#0a0a0a] transition-colors font-medium"
              >
                View all <ArrowRight className="w-3 h-3" />
              </Link>
            ) : null /* the leads panel carries its own footer link */}
          </div>
          <div className="flex-1 min-h-0">
            {panelTab === "timeline" ? (
              <div className="h-full p-5">
                <ProjectTimelineChart data={timelineMonths} />
              </div>
            ) : panelTab === "leads" ? (
              <LeadsProgress />
            ) : panelTab === "campaigns" ? (
              <MyCampaigns />
            ) : panelTab === "work" ? (
              <MyWork tickets={holdsPage("/tickets")} tasks={holdsPage("/tasks")} />
            ) : (
              <TodaySchedule cards={visibleCards} />
            )}
          </div>
        </div>
        )}

        {shows("activity") && (
        <div
          className={`min-h-0 ${panelTabs.length > 0 ? "lg:col-span-3" : "lg:col-span-10 lg:h-105"}`}
        >
          <NotificationPanel
            notifs={appNotifs}
            onMarkAllRead={() => {
              markAllRead();
              setAppNotifs(getNotifications(notifAccess));
            }}
          />
        </div>
        )}
      </div>
      )}

      {/* ── Network · Customers needing attention ────────────────────────────── */}
      {/* Two or three cards share a row and want the same height; one card
          on its own sizes to its content rather than standing as a tall,
          mostly-empty box. */}
      {bottomCards.length > 0 && (
      <div className={`grid grid-cols-1 ${bottomGrid} gap-4 mb-4 ${bottomCards.length > 1 ? "lg:h-105" : ""}`}>
        {/* Clocking in and out, for whoever has been given it. */}
        {shows("timeclock") && <TimeClock />}

        {/* A caller's own scoreboard, from the sheet rows they touched. */}
        {shows("calls") && <CallsToday />}

        {/* Network */}
        {shows("network") && (
        <div className="flex flex-col h-full bg-white border border-[#eaeaea] rounded-xl overflow-hidden">
          <div className="flex items-center justify-between px-5 py-4 border-b border-[#f4f4f4] shrink-0">
            <div className="flex items-center gap-2.5">
              <div className="p-1.5 rounded-lg bg-[#fafafa] border border-[#f0f0f0]">
                <Wifi className="w-3.5 h-3.5 text-[#666]" />
              </div>
              <div>
                <p className="text-sm font-semibold text-[#0a0a0a]">Network</p>
                <p className="text-[10px] text-[#999]">UniFi · real-time</p>
              </div>
            </div>
            <Link
              href="/sites"
              className="flex items-center gap-1 text-xs text-[#666] hover:text-[#0a0a0a] transition-colors font-medium"
            >
              All sites <ArrowRight className="w-3 h-3" />
            </Link>
          </div>

          {/* Stats row */}
          <div className="grid grid-cols-4 divide-x divide-[#f4f4f4] border-b border-[#f4f4f4] shrink-0">
            {[
              { label: "Total", value: unifi.total, color: "" },
              {
                label: "Online",
                value: unifi.online,
                color: unifi.online > 0 && unifi.offline === 0 ? "text-[#16a34a]" : "",
              },
              { label: "Offline", value: unifi.offline, color: unifi.offline > 0 ? "text-[#dc2626]" : "" },
              { label: "Alerts", value: unifi.alerts, color: unifi.alerts > 0 ? "text-[#d97706]" : "" },
            ].map(({ label, value, color }) => (
              <div key={label} className="py-3 text-center">
                {loading ? (
                  <div className="h-5 w-7 bg-[#f1f1f1] rounded animate-pulse mx-auto mb-1" />
                ) : (
                  <p className={`text-lg font-semibold tabular-nums ${color || "text-[#0a0a0a]"}`}>{value}</p>
                )}
                <p className="text-[10px] text-[#bbb]">{label}</p>
              </div>
            ))}
          </div>

          {/* Problem sites */}
          {!loading && unifi.problemSites.length === 0 ? (
            <div className="px-5 py-5 flex items-center gap-2.5 text-sm text-[#16a34a]">
              <CheckCircle className="w-4 h-4" />
              <span>All sites are healthy</span>
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto">
              {loading
                ? Array.from({ length: 3 }).map((_, i) => (
                    <div key={i} className="px-5 py-3 flex items-center gap-3 border-b border-[#f8f8f8] last:border-0">
                      <div className="w-2 h-2 rounded-full bg-[#f1f1f1] animate-pulse shrink-0" />
                      <div className="h-3 w-44 bg-[#f1f1f1] rounded animate-pulse" />
                      <div className="h-3 w-16 bg-[#f1f1f1] rounded animate-pulse ml-auto" />
                    </div>
                  ))
                : unifi.problemSites.map((site) => (
                    <Link
                      key={site.siteId}
                      href={`/sites/${site.siteId}`}
                      className="flex items-center justify-between px-5 py-3 border-b border-[#f8f8f8] last:border-0 hover:bg-[#fafafa] transition-colors group"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${site.connected ? "bg-[#d97706]" : "bg-[#dc2626]"}`}
                        />
                        <span className="text-sm text-[#0a0a0a] font-medium truncate group-hover:text-[#444] transition-colors">
                          {site.displayName}
                        </span>
                        {site.ispName && (
                          <div className="flex items-center gap-1 shrink-0">
                            <IspLogo ispName={site.ispName} size={12} />
                            <span className="text-[10px] text-[#bbb] hidden sm:block">{site.ispName}</span>
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {site.statistics.counts.criticalNotification > 0 && (
                          <span className="flex items-center gap-0.5 text-[10px] font-semibold text-[#d97706]">
                            <AlertTriangle className="w-3 h-3" />
                            {site.statistics.counts.criticalNotification}
                          </span>
                        )}
                        <span
                          className={`text-[10px] font-medium px-2 py-0.5 rounded-full border ${
                            site.connected
                              ? "bg-[#fffbeb] text-[#b45309] border-[#fde68a]"
                              : "bg-[#fef2f2] text-[#b91c1c] border-[#fecaca]"
                          }`}
                        >
                          {site.connected ? "Alerts" : "Offline"}
                        </span>
                      </div>
                    </Link>
                  ))}

              {!loading && unifi.problemSites.length > 0 && (
                <div className="px-5 py-3 border-t border-[#f4f4f4]">
                  <Link
                    href="/alerts"
                    className="flex items-center gap-1 text-xs text-[#666] hover:text-[#0a0a0a] transition-colors font-medium"
                  >
                    View all alerts <ArrowRight className="w-3 h-3" />
                  </Link>
                </div>
              )}
            </div>
          )}
        </div>

        )}

        {/* Customers needing attention */}
        {shows("billing") && (
        <div className="flex flex-col h-full bg-white border border-[#eaeaea] rounded-xl overflow-hidden">
          <div className="flex items-center justify-between px-5 py-4 border-b border-[#f4f4f4] shrink-0">
            <div className="flex items-center gap-2.5">
              <div className="p-1.5 rounded-lg bg-[#fafafa] border border-[#f0f0f0]">
                <DollarSign className="w-3.5 h-3.5 text-[#666]" />
              </div>
              <div>
                <p className="text-sm font-semibold text-[#0a0a0a]">Customers Needing Attention</p>
                <p className="text-[10px] text-[#999]">
                  {hasInvoices ? "Past due invoices" : "Outstanding balances"}
                </p>
              </div>
            </div>
            <Link
              href={hasInvoices ? "/billing" : "/customers"}
              className="flex items-center gap-1 text-xs text-[#666] hover:text-[#0a0a0a] transition-colors font-medium"
            >
              {hasInvoices ? "Receivables" : "All customers"} <ArrowRight className="w-3 h-3" />
            </Link>
          </div>

          {/* Stats row. The invoice numbers answer a different question
              than the balances do, so the labels change with them rather
              than quietly meaning something else. */}
          <div className="grid grid-cols-4 divide-x divide-[#f4f4f4] border-b border-[#f4f4f4] shrink-0">
            {(hasInvoices
              ? [
                  {
                    label: "Past due",
                    value: pastDue.length,
                    color: pastDue.length > 0 ? "text-[#dc2626]" : "",
                  },
                  {
                    label: "Owed",
                    value: `$${pastDueOwed.toFixed(0)}`,
                    color: pastDueOwed > 0 ? "text-[#dc2626]" : "",
                  },
                  {
                    label: "2+ months",
                    value: multiMonth,
                    color: multiMonth > 0 ? "text-[#d97706]" : "",
                  },
                  {
                    label: "Oldest",
                    value: worstDays > 0 ? `${worstDays}d` : "-",
                    color: worstDays > 60 ? "text-[#dc2626]" : worstDays > 0 ? "text-[#d97706]" : "",
                  },
                ]
              : [
                  { label: "Total", value: customers.length, color: "" },
                  {
                    label: "Unpaid",
                    value: unpaidCustomers.length,
                    color: unpaidCustomers.length > 0 ? "text-[#dc2626]" : "",
                  },
                  {
                    label: "Total Owed",
                    value: `$${totalOwed.toFixed(0)}`,
                    color: totalOwed > 0 ? "text-[#dc2626]" : "",
                  },
                  {
                    label: "Highest",
                    value: `$${(unpaidCustomers[0]?.owed ?? 0).toFixed(0)}`,
                    color: unpaidCustomers.length > 0 ? "text-[#d97706]" : "",
                  },
                ]
            ).map(({ label, value, color }) => (
              <div key={label} className="py-3 text-center">
                {loading ? (
                  <div className="h-5 w-10 bg-[#f1f1f1] rounded animate-pulse mx-auto mb-1" />
                ) : (
                  <p className={`text-lg font-semibold tabular-nums ${color || "text-[#0a0a0a]"}`}>{value}</p>
                )}
                <p className="text-[10px] text-[#bbb]">{label}</p>
              </div>
            ))}
          </div>

          {/* Who to chase. Each row carries the two things that decide
              whether it is a phone call: how many months they have missed,
              and how long the oldest one has been sitting. */}
          {hasInvoices ? (
            pastDue.length === 0 ? (
              <div className="px-5 py-5 flex items-center gap-2.5 text-sm text-[#16a34a]">
                <CheckCircle className="w-4 h-4" />
                <span>Nobody is past due</span>
              </div>
            ) : (
              <div className="flex-1 overflow-y-auto">
                {pastDue.slice(0, 5).map((a) => (
                  <Link
                    key={a.customerId}
                    href={`/customers/${a.customerId}`}
                    className="flex items-center justify-between px-5 py-3 border-b border-[#f8f8f8] last:border-0 hover:bg-[#fafafa] transition-colors group gap-2"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          a.daysOverdue > 60 ? "bg-[#dc2626]" : "bg-[#f97316]"
                        }`}
                      />
                      <div className="min-w-0">
                        <p className="text-sm text-[#0a0a0a] font-medium truncate group-hover:text-[#444] transition-colors">
                          {a.customer}
                        </p>
                        <p className="text-[10px] text-[#999]">{a.daysOverdue}d overdue</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        className={`flex items-center gap-0.5 text-[10px] font-semibold ${
                          a.unpaid.length > 1 ? "text-[#dc2626]" : "text-[#d97706]"
                        }`}
                      >
                        <AlertTriangle className="w-3 h-3" />
                        {a.unpaid.length}
                      </span>
                      <span className="text-[10px] font-medium px-2 py-0.5 rounded-full border bg-[#fffbeb] text-[#b45309] border-[#fde68a] tabular-nums">
                        ${a.owed.toFixed(0)}
                      </span>
                    </div>
                  </Link>
                ))}

                <div className="px-5 py-3 border-t border-[#f4f4f4]">
                  <Link
                    href="/billing"
                    className="flex items-center gap-1 text-xs text-[#666] hover:text-[#0a0a0a] transition-colors font-medium"
                  >
                    {pastDue.length > 5 ? `All ${pastDue.length} past due` : "Open receivables"}{" "}
                    <ArrowRight className="w-3 h-3" />
                  </Link>
                </div>
              </div>
            )
          ) : unpaidCustomers.length === 0 ? (
            <div className="px-5 py-5 flex items-center gap-2.5 text-sm text-[#16a34a]">
              <CheckCircle className="w-4 h-4" />
              <span>No outstanding balances</span>
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto">
              {unpaidCustomers.slice(0, 5).map((c) => (
                <Link
                  key={`${c.id}-${c.parentId}`}
                  href={`/customers/${c.id}`}
                  className="flex items-center justify-between px-5 py-3 border-b border-[#f8f8f8] last:border-0 hover:bg-[#fafafa] transition-colors group"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-2 h-2 rounded-full bg-[#f97316] shrink-0" />
                    <span className="text-sm text-[#0a0a0a] font-medium truncate group-hover:text-[#444] transition-colors">
                      {c.company}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-[10px] font-medium px-2 py-0.5 rounded-full border bg-[#fffbeb] text-[#b45309] border-[#fde68a]">
                      ${c.owed.toFixed(0)}
                    </span>
                  </div>
                </Link>
              ))}

              <div className="px-5 py-3 border-t border-[#f4f4f4]">
                <Link
                  href="/customers"
                  className="flex items-center gap-1 text-xs text-[#666] hover:text-[#0a0a0a] transition-colors font-medium"
                >
                  View all unpaid <ArrowRight className="w-3 h-3" />
                </Link>
              </div>
            </div>
          )}
        </div>
        )}
      </div>
      )}
    </div>
  );
}

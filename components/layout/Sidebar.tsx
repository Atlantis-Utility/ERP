"use client";

import Link from "next/link";
import PersonAvatar from "@/components/ui/PersonAvatar";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { getUnreadCountByPrefId, TICKET_NOTIF_PREF_ID } from "@/lib/notifications";
import BrandMark from "@/components/ui/BrandMark";
import {
  LayoutDashboard,
  Building2,
  TicketCheck,
  KanbanSquare,
  MailCheck,
  Settings2,
  Wifi,
  AlertTriangle,
  Users,
  Clock,
  FolderKanban,
  FileBarChart,
  ScrollText,
  ChevronLeft,
  ChevronRight,
  X,
  DollarSign,
  BookUser,
  Cpu,
  KeyRound,
  Zap,
  CalendarDays,
  StickyNote,
  Target,
  Boxes,
  Sparkles,
  Bot,
} from "lucide-react";

interface NavItem {
  label: string;
  href: string;
  icon: React.ElementType;
}

interface SidebarProps {
  collapsed: boolean;
  onToggle: () => void;
  mobileOpen?: boolean;
  onMobileClose?: () => void;
  allowedHrefs?: string[]; // undefined = admin, show all
  userDisplayName?: string;
  userInitials?: string;
  userSubtext?: string;
}

const navSections: { label: string; items: NavItem[] }[] = [
  {
    label: "",
    items: [
      { label: "Dashboard", href: "/",          icon: LayoutDashboard },
      { label: "Customers", href: "/customers", icon: Building2       },
      { label: "Billing",   href: "/billing",   icon: DollarSign      },
      { label: "Leads",     href: "/leads",     icon: Target          },
      { label: "Tickets",      href: "/tickets",      icon: TicketCheck },
      // Messages left the menu on 2026-12-18: the shared SMS inbox is the
      // portal's job (../SMS), and two front doors to one mailbox is two
      // places for a reply to go missing. The route stays live and
      // grantable, like the others taken out below.
      { label: "Quick Access", href: "/quick-access", icon: Zap        },
    ],
  },
  // What the nightly agents produced, kept together and away from the pages
  // that hold the data they wrote into. Both are queues a person works
  // through, not databases to search: the sweep's leads and the drafted
  // customer replies.
  {
    label: "AI",
    items: [
      { label: "AI Leads",      href: "/ai/leads",   icon: Sparkles },
      { label: "Support Agent", href: "/ai/support", icon: Bot      },
    ],
  },
  // Back after being switched off for the two months the API user had no
  // scope, when every page in here could only say "Invalid Scope". All of
  // these were verified against live data on 2026-11-23.
  //
  // Note this list is the menu and lib/nav-pages.ts is the permission
  // surface - they are separate, and a page added only to NAV_PAGES is
  // reachable by URL but has no link. Add to both.
  //
  // Conferences and Wake-Up Calls are deliberately absent. `conference/read`
  // is refused outright for this account (403), and wake-up calls can only
  // be read one extension at a time, which the page does not ask for. Both
  // pages still exist and still explain themselves if visited directly;
  // they go back in the menu when they can answer.
  //
  // So are Subscribers, Phone Numbers, Call Records, Recordings, Voicemail,
  // Devices and Queues, for a different reason: every one of them is a
  // customer picker followed by that customer's data, and the customer page
  // already carries the same data as a tab (Extensions, Numbers, Call
  // History, Recordings, Voicemail, Devices, Call Queues). Two routes to one
  // answer is two places to look and two places to be wrong. The routes stay
  // live and grantable - a direct URL still works, and NAV_PAGES still gates
  // them - they just aren't a second front door.
  //
  // What's left here is the reseller-wide part, the things that genuinely
  // have no per-customer home: the contact and department directories (both
  // read a domain the customer page never shows), the dial plan, and the
  // device catalogue. Billing moved up next to Customers, because money is
  // not a telephony setting.
  {
    label: "RingLogix",
    items: [
      { label: "Contacts",      href: "/contacts",      icon: BookUser    },
      // Departments, Dial Rules and Device Models were taken out of the menu
      // on 2026-12-18. Same reason as the pages below them: each is a
      // reseller-wide list that the customer page already carries per
      // customer, so the menu entry was a second front door to an answer you
      // reach from the customer you were already looking at. The routes stay
      // live and NAV_PAGES still grants them - only the links are gone.
    ],
  },
  {
    label: "UniFi",
    items: [
      { label: "Sites",  href: "/sites",  icon: Wifi },
      { label: "Alerts", href: "/alerts", icon: AlertTriangle },
    ],
  },
  {
    label: "GDMS",
    items: [
      { label: "Devices", href: "/gdms", icon: Cpu },
    ],
  },
  {
    label: "Operations",
    items: [
      { label: "Tasks",     href: "/tasks",     icon: KanbanSquare },
      { label: "Review",    href: "/review",    icon: MailCheck    },
      { label: "Calendar",  href: "/calendar",  icon: CalendarDays },
      { label: "Projects",  href: "/projects",  icon: FolderKanban },
      { label: "Notes",     href: "/notes",     icon: StickyNote   },
      { label: "Reports",   href: "/reports",   icon: FileBarChart },
      { label: "Inventory", href: "/inventory", icon: Boxes       },
      { label: "Logs",      href: "/logs",      icon: ScrollText   },
    ],
  },
  {
    label: "People",
    items: [
      { label: "Employees",  href: "/employees",  icon: Users },
      { label: "Time Clock", href: "/time-clock", icon: Clock },
    ],
  },
  {
    label: "Security",
    items: [
      { label: "Vault", href: "/vault", icon: KeyRound },
    ],
  },
];

export default function Sidebar({ collapsed, onToggle, mobileOpen = false, onMobileClose, allowedHrefs, userDisplayName = "Yash Harale", userSubtext = "Admin" }: SidebarProps) {
  const pathname = usePathname();
  const [unseenTickets, setUnseenTickets] = useState(0);

  useEffect(() => {
    setUnseenTickets(getUnreadCountByPrefId(TICKET_NOTIF_PREF_ID));
    function onNotif() { setUnseenTickets(getUnreadCountByPrefId(TICKET_NOTIF_PREF_ID)); }
    window.addEventListener("app-notification", onNotif as EventListener);
    return () => window.removeEventListener("app-notification", onNotif as EventListener);
  }, []);

  function isActive(href: string) {
    if (href === "/") return pathname === "/";
    return pathname.startsWith(href);
  }

  const visibleSections = navSections
    .map((section) => ({
      ...section,
      items: section.items.filter(
        (item) => !allowedHrefs || allowedHrefs.includes(item.href)
      ),
    }))
    .filter((section) => section.items.length > 0);

  return (
    /*
     * Outer div — owns width + transform transitions.
     * Desktop: always visible, width varies by collapsed state.
     * Mobile: slides in as a drawer (translate-x-0 / -translate-x-full).
     * No overflow-hidden — toggle button at -right-3 must not be clipped.
     */
    <div
      className={[
        "fixed top-0 left-0 h-full z-40 w-60 transition-[width,transform] duration-200 ease-in-out",
        collapsed ? "md:w-16" : "md:w-60",
        "md:translate-x-0",
        mobileOpen ? "translate-x-0" : "-translate-x-full",
      ].join(" ")}
    >
      {/* Desktop collapse toggle — hidden on mobile */}
      <button
        onClick={onToggle}
        className="hidden md:flex absolute -right-3 top-5 w-6 h-6 rounded-full bg-white border border-[#d4d4d4] items-center justify-center shadow-md hover:shadow-lg hover:border-[#aaa] transition-all z-50"
        data-tip={collapsed ? "Expand sidebar" : "Collapse sidebar"}
      >
        {collapsed
          ? <ChevronRight className="w-3 h-3 text-[#444]" />
          : <ChevronLeft  className="w-3 h-3 text-[#444]" />
        }
      </button>

      {/* Inner aside — overflow-hidden clips labels during desktop collapse animation */}
      <aside className="h-full w-full bg-white border-r border-[#eaeaea] flex flex-col overflow-hidden">

        {/* Logo row */}
        <div className="h-14 flex items-center border-b border-[#eaeaea] shrink-0 px-4">
          {collapsed ? (
            // The 64px rail fits the mark but not the name.
            <span className="mx-auto" data-tip="Atlantis Utility"><BrandMark size={28} /></span>
          ) : (
            <div className="flex items-center justify-between w-full">
              <span className="flex items-center gap-2.5 min-w-0">
                <BrandMark size={26} />
                <p className="font-display text-[15px] font-bold text-fg leading-none whitespace-nowrap tracking-[-0.01em]">Atlantis Utility</p>
              </span>
              {/* Mobile close button */}
              <button
                onClick={onMobileClose}
                className="md:hidden p-1.5 rounded-lg hover:bg-[#f5f5f5] transition-colors text-[#888]"
                aria-label="Close navigation"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>

        {/* Navigation */}
        <nav className="flex-1 overflow-y-auto overflow-x-hidden py-3 space-y-1">
          {visibleSections.map((section, i) => (
            <div key={section.label || i} className={collapsed ? "py-1" : "py-1 px-2"}>
              {!collapsed ? (
                section.label ? (
                  <p className="text-[11px] font-semibold text-[#bbb] uppercase tracking-widest px-2 mb-1.5 mt-2 first:mt-0">
                    {section.label}
                  </p>
                ) : (
                  <div className="mb-1.5" />
                )
              ) : (
                i > 0 && <div className="h-px bg-[#f0f0f0] mx-3 mb-1 mt-2" />
              )}

              <ul className="space-y-0.5">
                {section.items.map((item) => {
                  const active = isActive(item.href);
                  return (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        onClick={onMobileClose}
                        title={collapsed ? item.label : undefined}
                        className={`group relative flex items-center rounded-lg transition-colors ${
                          collapsed
                            ? "w-10 h-9 mx-auto justify-center"
                            : "gap-2.5 px-2.5 py-2 w-full"
                        } ${
                          active
                            ? "bg-[#f0f0f0] text-[#0a0a0a]"
                            : "text-[#888] hover:bg-[#f5f5f5] hover:text-[#0a0a0a]"
                        }`}
                      >
                        <item.icon className={`shrink-0 ${collapsed ? "w-4 h-4" : "w-4 h-4"}`} />

                        {!collapsed && (
                          <span className="text-sm font-medium leading-none whitespace-nowrap flex-1">
                            {item.label}
                          </span>
                        )}

                        {!collapsed && item.href === "/tickets" && unseenTickets > 0 && (
                          <span className="ml-auto flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-[#dc2626] text-white text-[11px] font-bold leading-none">
                            {unseenTickets > 99 ? "99+" : unseenTickets}
                          </span>
                        )}

                        {collapsed && item.href === "/tickets" && unseenTickets > 0 && (
                          <span className="absolute top-1 right-1.5 w-2 h-2 rounded-full bg-[#dc2626] ring-2 ring-white" />
                        )}

                        {collapsed && (
                          <span className="pointer-events-none absolute left-full ml-3 px-2 py-1.5 bg-[#111] text-white text-[12.5px] font-medium rounded-lg opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap z-50 shadow-lg">
                            {item.label}
                          </span>
                        )}

                        {collapsed && active && (
                          <span className="absolute right-1 top-1/2 -translate-y-1/2 w-1 h-1 rounded-full bg-[#0a0a0a]" />
                        )}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

        {/* Bottom: settings + user */}
        <div className={`border-t border-[#eaeaea] py-3 shrink-0 ${collapsed ? "" : "px-2"}`}>
          <Link
            href="/settings"
            onClick={onMobileClose}
            title={collapsed ? "Settings" : undefined}
            className={`group relative flex items-center rounded-lg transition-colors ${
              collapsed
                ? "w-10 h-9 mx-auto justify-center"
                : "gap-2.5 px-2.5 py-2 w-full"
            } ${
              isActive("/settings")
                ? "bg-[#f0f0f0] text-[#0a0a0a]"
                : "text-[#888] hover:bg-[#f5f5f5] hover:text-[#0a0a0a]"
            }`}
          >
            <Settings2 className="w-4 h-4 shrink-0" />
            {!collapsed && (
              <span className="text-sm font-medium whitespace-nowrap">Settings</span>
            )}
            {collapsed && (
              <span className="pointer-events-none absolute left-full ml-3 px-2 py-1.5 bg-[#111] text-white text-[12.5px] font-medium rounded-lg opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap z-50 shadow-lg">
                Settings
              </span>
            )}
          </Link>

          <Link
            href="/account"
            onClick={onMobileClose}
            title={collapsed ? "My Profile" : undefined}
            className={`group flex items-center gap-2.5 mt-1 rounded-lg transition-colors hover:bg-[#f5f5f5] ${collapsed ? "justify-center py-2 w-10 h-9 mx-auto" : "px-2.5 py-2 w-full"}`}
          >
            <PersonAvatar name={userDisplayName} size="sm" tip={false} className="shrink-0" />
            {!collapsed && (
              <div className="min-w-0">
                <p className="text-sm font-medium text-[#0a0a0a] truncate leading-none">{userDisplayName}</p>
                <p className="text-[12.5px] text-[#999] mt-0.5 leading-none truncate">{userSubtext}</p>
              </div>
            )}
            {collapsed && (
              <span className="pointer-events-none absolute left-full ml-3 px-2 py-1.5 bg-[#111] text-white text-[12.5px] font-medium rounded-lg opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap z-50 shadow-lg">
                My Profile
              </span>
            )}
          </Link>
        </div>

      </aside>
    </div>
  );
}

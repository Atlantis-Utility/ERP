// This file contains only type definitions.
// All runtime data lives in Firestore — use lib/db/employees.ts to read/write.

export type EmployeeStatus = 'active' | 'on-leave' | 'remote';

export type AccessRole = "Administrator" | "Manager" | "Analyst" | "Contributor" | "Viewer";

export interface Employee {
  id: string;
  name: string;
  email: string;
  phone: string;
  role: string;
  accessRole?: AccessRole;
  status: EmployeeStatus;
  startDate: string;
  location: string;
  access?: string[];
  /**
   * Which dashboard panels they see (lib/dashboard-widgets.ts). Absent
   * means the default: their own day, and nothing about the business.
   */
  dashboard?: string[];
  /**
   * Grants that sit inside a page they already hold - today only whether
   * the Customers page shows them money (lib/page-options.ts). Absent
   * means none of them.
   */
  pageOptions?: string[];
  /** How much of Messages they see (lib/messages/scope.ts). Absent = everything. */
  messagesScope?: { mode: "all" | "numbers" | "internal"; numbers: string[]; extension?: string };
  /** What AI does for them (lib/ai-access.ts). Absent = everything. */
  aiAccess?: string[];
  /**
   * Whether the nightly job reads this person's mailbox.
   *
   * Not a permission - the others on this record say what someone may see,
   * this one says what is done to them. It is off unless somebody has
   * deliberately turned it on, and absent counts as off: a mailbox is never
   * read because a field was missing.
   */
  emailIntel?: boolean;
  /**
   * Whether the morning job texts this person about their calendar.
   *
   * Like emailIntel this is something done TO them, not something they are
   * shown, so absent counts as off: a phone is never texted because a field
   * was missing. Unlike emailIntel it is not tied to the AI pages - being
   * told about your own day does not require being given anything.
   */
  smsAlerts?: boolean;
  /**
   * The face this person shows (lib/avatars.ts). Unset means the default
   * for `gender`, chosen by email so it stays the same everywhere.
   */
  avatar?: string;
  /**
   * Only ever set by the person or an administrator, and only used to pick
   * a default avatar. Never inferred from a name.
   */
  gender?: "woman" | "man" | "unspecified";
  salary: number;
  department?: string;
  manager?: string;
  skills?: string[];
}

export interface MonthlyData {
  month: string;
  revenue: number;
  expenses: number;
  headcount: number;
}

export interface ActivityItem {
  id: string;
  type: 'hire' | 'promotion' | 'leave' | 'return' | 'review';
  employee: string;
  description: string;
  date: string;
  avatar: string;
}

// Kept for legacy imports — real data is in Firestore
export const employees: Employee[] = [];
export const monthlyData: MonthlyData[] = [];
export const recentActivity: ActivityItem[] = [];
export const dashboardStats = {
  totalEmployees: 0,
  activeEmployees: 0,
  openPositions: 0,
  avgTenure: '-',
  monthlyRevenue: '-',
  revenueGrowth: '-',
  activeProjects: 0,
  completedThisMonth: 0,
};

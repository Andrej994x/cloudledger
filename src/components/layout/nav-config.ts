import {
  Activity,
  BarChart3,
  Bell,
  Building2,
  Cable,
  ContactRound,
  FileText,
  FolderKanban,
  GitCompareArrows,
  LayoutDashboard,
  Lightbulb,
  ListChecks,
  Network,
  PiggyBank,
  ScrollText,
  Server,
  Settings,
  ShieldCheck,
  Tags,
  type LucideIcon,
} from "lucide-react";
import type { Permission } from "@/lib/permissions";

export interface NavItem {
  label: string;
  /** Path relative to the workspace base ("/app" or "/demo"). */
  path: string;
  icon: LucideIcon;
  permission?: Permission;
  /** Data-tour anchor used by the guided demo tour. */
  tour?: string;
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

export const NAV_GROUPS: NavGroup[] = [
  {
    label: "Overview",
    items: [
      { label: "Dashboard", path: "", icon: LayoutDashboard, tour: "nav-dashboard" },
      { label: "Action Center", path: "/actions", icon: ListChecks, tour: "nav-actions" },
    ],
  },
  {
    label: "Estate",
    items: [
      { label: "Clients", path: "/clients", icon: Building2, permission: "clients.view" },
      {
        label: "Inventory",
        path: "/inventory",
        icon: Server,
        permission: "inventory.view",
        tour: "nav-inventory",
      },
      {
        label: "Infrastructure Map",
        path: "/map",
        icon: Network,
        permission: "inventory.view",
        tour: "nav-map",
      },
      {
        label: "Projects & Environments",
        path: "/projects",
        icon: FolderKanban,
        permission: "inventory.view",
      },
    ],
  },
  {
    label: "Intelligence",
    items: [
      {
        label: "Costs",
        path: "/costs",
        icon: BarChart3,
        permission: "costs.view",
        tour: "nav-costs",
      },
      { label: "Budgets", path: "/budgets", icon: PiggyBank, permission: "costs.view" },
      {
        label: "Security",
        path: "/security",
        icon: ShieldCheck,
        permission: "security.view",
        tour: "nav-security",
      },
      { label: "Identity", path: "/identity", icon: ContactRound, permission: "identity.view" },
      { label: "Monitoring", path: "/monitoring", icon: Activity, permission: "monitoring.view" },
      { label: "Changes", path: "/changes", icon: GitCompareArrows, permission: "changes.view" },
      {
        label: "Recommendations",
        path: "/recommendations",
        icon: Lightbulb,
        permission: "recommendations.view",
      },
      { label: "Governance", path: "/governance", icon: Tags, permission: "governance.view" },
    ],
  },
  {
    label: "Operate",
    items: [
      { label: "Connections", path: "/connections", icon: Cable, permission: "connections.view" },
      { label: "Reports", path: "/reports", icon: FileText, permission: "reports.generate" },
      {
        label: "Notifications",
        path: "/notifications",
        icon: Bell,
        permission: "notifications.view",
      },
      { label: "Audit Log", path: "/audit", icon: ScrollText, permission: "audit.view" },
      { label: "Settings", path: "/settings", icon: Settings },
    ],
  },
];

export const ALL_NAV_ITEMS = NAV_GROUPS.flatMap((g) => g.items);

import {
  ArrowLeftRight,
  BarChart3,
  LayoutDashboard,
  ListChecks,
  ScrollText,
  Server,
  Settings,
  Cable,
  UserRound,
  Users,
  type LucideIcon,
} from "lucide-react";

import type { Crumb } from "@/components/shared/breadcrumb";
import type { Role } from "@/lib/api/types";

export interface NavItem {
  to: string;
  label: string;
  tenantLabel?: string;
  icon: LucideIcon;
  roles: Role[];
  group: "operations" | "resources" | "system" | "account";
}

const navItems: NavItem[] = [
  { to: "/overview", label: "概览", icon: LayoutDashboard, roles: ["owner"], group: "operations" },
  { to: "/nodes", label: "节点", icon: Server, roles: ["owner"], group: "resources" },
  { to: "/lines", label: "线路", icon: Cable, roles: ["owner"], group: "resources" },
  { to: "/forwards", label: "转发", tenantLabel: "我的转发", icon: ArrowLeftRight, roles: ["owner", "tenant"], group: "resources" },
  { to: "/tenants", label: "租户", icon: Users, roles: ["owner"], group: "resources" },
  { to: "/operations", label: "操作记录", icon: ListChecks, roles: ["owner", "tenant"], group: "system" },
  { to: "/usage", label: "流量", icon: BarChart3, roles: ["owner", "tenant"], group: "system" },
  { to: "/audit", label: "审计", icon: ScrollText, roles: ["owner"], group: "system" },
  { to: "/settings", label: "设置", icon: Settings, roles: ["owner"], group: "system" },
  { to: "/account", label: "账号", icon: UserRound, roles: ["tenant"], group: "account" },
];

/** 根据后端返回的角色裁剪导航（纯体验层，后端仍是安全边界） */
export function navForRole(role: Role): NavItem[] {
  return navItems
    .filter((item) => item.roles.includes(role))
    .map((item) => (role === "tenant" && item.tenantLabel ? { ...item, label: item.tenantLabel } : item));
}

export const pageTitles: Record<string, string> = {
  "/overview": "概览",
  "/forwards": "转发",
  "/nodes": "节点",
  "/lines": "线路",
  "/tenants": "租户",
  "/usage": "流量",
  "/operations": "操作记录",
  "/audit": "审计",
  "/settings": "设置",
  "/account": "账号",
};

/**
 * 由路径推导面包屑。段数超过一段时，第一段变成可点的返回路径——
 * 深层页面（例如 /tenants/:id）以前没有任何返回入口。
 * 末段的可读名称由页面自己通过 useBreadcrumbTail 提供，拿不到时退回路径片段。
 */
export function crumbsForPath(pathname: string, tail?: string | null): Crumb[] {
  const segments = pathname.split("/").filter(Boolean);
  if (!segments.length) return [{ label: "控制台" }];

  const rootPath = `/${segments[0]}`;
  const rootLabel = pageTitles[rootPath] ?? "控制台";
  if (segments.length === 1) return [{ label: rootLabel }];

  return [
    { label: rootLabel, to: rootPath },
    { label: tail ?? decodeURIComponent(segments[segments.length - 1]) },
  ];
}

import { Waypoints } from "lucide-react";
import { NavLink } from "react-router";

import { cn } from "@/lib/utils";
import type { Account } from "@/lib/api/types";
import { navForRole } from "./nav-config";

const groupLabels = {
  operations: "运行",
  resources: "资源",
  system: "系统",
  account: "个人设置",
} as const;

export function SidebarNav({ account, onNavigate }: { account: Account; onNavigate?: () => void }) {
  const items = navForRole(account.role);
  const groups = Array.from(new Set(items.map((item) => item.group)));
  return (
    <nav aria-label="主导航" className="flex flex-col gap-5 px-3">
      {groups.map((group) => (
        <div key={group} className="space-y-0.5">
          {account.role === "owner" || group === "account" ? <p className="px-3 pb-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{groupLabels[group]}</p> : null}
          {items.filter((item) => item.group === group).map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              onClick={onNavigate}
              className={({ isActive }) =>
                cn(
                  "group flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium text-muted-foreground transition-colors duration-200 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  isActive && "bg-primary/10 text-primary",
                )
              }
            >
              <item.icon className="h-4 w-4 transition-transform group-hover:scale-105" aria-hidden />
              {item.label}
            </NavLink>
          ))}
        </div>
      ))}
    </nav>
  );
}

export function SidebarBrand() {
  return (
    <div className="flex items-center gap-2.5 px-6 py-5">
      <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary text-primary-foreground">
        <Waypoints className="h-4 w-4" aria-hidden />
      </div>
      <div className="leading-tight">
        <p className="text-sm font-semibold leading-5">L4Way</p>
        <p className="text-xs leading-5 text-muted-foreground">四层转发控制台</p>
      </div>
    </div>
  );
}

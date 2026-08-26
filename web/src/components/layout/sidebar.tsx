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
    <nav aria-label="主导航" className="flex flex-col gap-section px-3">
      {groups.map((group) => (
        <div key={group} className="flex flex-col gap-0.5">
          {account.role === "owner" || group === "account" ? (
            <p className="px-3 pb-1.5 text-label uppercase text-muted-foreground">{groupLabels[group]}</p>
          ) : null}
          {items
            .filter((item) => item.group === group)
            .map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                onClick={onNavigate}
                className={({ isActive }) =>
                  cn(
                    "group relative flex items-center gap-2.5 rounded-md px-3 py-2 text-body-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card",
                    isActive && "bg-primary-soft font-semibold text-primary-ink",
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    {/* 选中态除了底色还有一条左侧标记，扫视时不必依赖颜色 */}
                    <span
                      className={cn(
                        "absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-primary transition-opacity",
                        isActive ? "opacity-100" : "opacity-0",
                      )}
                      aria-hidden
                    />
                    <item.icon className="size-4 shrink-0" aria-hidden />
                    {item.label}
                  </>
                )}
              </NavLink>
            ))}
        </div>
      ))}
    </nav>
  );
}

export function SidebarBrand() {
  return (
    <div className="flex items-center gap-2.5 border-b px-5 py-4">
      {/*
       * 透明 PNG，直接落在侧边栏底色上，浅色深色都不用换图。
       * 用 64px 的图渲染成 32px，保证高 DPI 屏不糊。
       */}
      <img
        src="/logo-64.png"
        width={32}
        height={32}
        alt=""
        aria-hidden
        className="size-8 shrink-0 select-none"
        draggable={false}
      />
      <div className="min-w-0">
        <p className="text-body font-semibold leading-tight">L4Way</p>
        <p className="text-label normal-case leading-tight text-muted-foreground">四层转发控制台</p>
      </div>
    </div>
  );
}

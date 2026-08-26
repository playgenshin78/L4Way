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
    /*
     * 高度必须和 Topbar 的 h-14 一致，否则侧边栏这条下边线
     * 和顶栏那条下边线会错开（之前差了 9.75px）。
     */
    <div className="shrink-0 border-b">
      <div className="flex h-14 items-center gap-2.5 px-5">
        {/*
         * 透明 PNG，浅色深色都不用换图。图已按视觉重心（而非包围盒）居中，
         * 所以这里的 items-center 就是视觉居中。64px 的图渲染成 28px，高 DPI 屏不糊。
         */}
        <img
          src="/logo-64.png"
          width={28}
          height={28}
          alt=""
          aria-hidden
          className="size-7 shrink-0 select-none"
          draggable={false}
        />
        {/* 只留字标。标语属于登录页，不该在每一页的角落里重复一遍 */}
        <p className="truncate text-body font-semibold tracking-tight">L4Way</p>
      </div>
    </div>
  );
}

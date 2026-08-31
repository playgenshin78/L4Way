import { NavLink } from "react-router";

import { cn } from "@/lib/utils";
import type { Account } from "@/lib/api/types";
import { navForRole } from "./nav-config";

/** 分组只用来分段，不渲染标题——靠间距区分即可 */
const groupOrder = ["operations", "resources", "system", "account"] as const;

export function SidebarNav({ account, onNavigate }: { account: Account; onNavigate?: () => void }) {
  const items = navForRole(account.role);
  const groups = groupOrder.filter((group) => items.some((item) => item.group === group));

  return (
    /* 组与组之间空开，组内条目贴紧：不加标题也能看出这是三类东西 */
    <nav aria-label="主导航" className="flex flex-col gap-5 px-3 py-4">
      {groups.map((group) => (
        <div key={group} className="flex flex-col gap-0.5">
          {items
            .filter((item) => item.group === group)
            .map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                onClick={onNavigate}
                className={({ isActive }) =>
                  cn(
                    "flex h-9 items-center gap-2.5 rounded-md px-3 text-body-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card",
                    // 选中态不画左侧竖条：底色 + 字重 + 前景色已经够了，
                    // 那根小蓝杠是到处都能看到的默认写法，不是这个产品的东西
                    isActive && "bg-accent font-semibold text-foreground",
                  )
                }
              >
                <item.icon className="size-4 shrink-0" aria-hidden />
                <span className="truncate">{item.label}</span>
              </NavLink>
            ))}
        </div>
      ))}
    </nav>
  );
}

export function SidebarBrand() {
  /* 不画分隔线：侧边栏整体靠阴影浮在内容之上，再加横线就是两套层次语言混用 */
  return (
    <div className="flex h-14 shrink-0 items-center gap-2.5 px-5">
      <img
        src="/logo-64.png"
        width={28}
        height={28}
        alt=""
        aria-hidden
        className="size-7 shrink-0 select-none"
        draggable={false}
      />
      <p className="truncate text-body font-semibold tracking-tight">L4Way</p>
    </div>
  );
}

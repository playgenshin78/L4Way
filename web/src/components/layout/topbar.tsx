import { KeyRound, LogOut, Menu, Monitor, Moon, Sun, UserRound } from "lucide-react";
import { useState } from "react";
import { useLocation, useNavigate } from "react-router";

import { Breadcrumb } from "@/components/shared/breadcrumb";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Badge } from "@/components/ui/badge";
import { useTheme } from "@/components/shared/theme-provider";
import { useLogout } from "@/features/auth/hooks";
import type { Account } from "@/lib/api/types";
import { NotificationBell } from "./notification-bell";
import { useBreadcrumbTail } from "./breadcrumb-context";
import { crumbsForPath } from "./nav-config";
import { SidebarBrand, SidebarNav } from "./sidebar";

const themeOptions = [
  { value: "light", label: "浅色", icon: Sun },
  { value: "dark", label: "深色", icon: Moon },
  { value: "system", label: "跟随系统", icon: Monitor },
] as const;

export function Topbar({ account }: { account: Account }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const { theme, setTheme, resolvedTheme } = useTheme();
  const logout = useLogout();
  const tail = useBreadcrumbTail();

  // 顶栏放位置，不放标题：页面标题由 PageHeader 的 <h1> 独占，
  // 这里原来那个 <h2> 只是把同一个词重复一遍，还让标题层级变成 h2 在 h1 之前。
  const crumbs = crumbsForPath(location.pathname, tail);

  async function handleLogout() {
    try {
      await logout.mutateAsync();
    } finally {
      navigate("/login", { replace: true });
    }
  }

  return (
    /*
     * 不画 border-b：这条线只覆盖内容列，左端在侧边栏边上凭空断掉，
     * 而侧边栏本身是"靠阴影表达高度、不画线"的。两套语言混用才是那股怪劲。
     * 顶栏与内容的分离交给背景模糊和下面这层极浅的投影。
     */
    <header className="sticky top-0 z-20 bg-background/85 shadow-[0_1px_0_0_hsl(var(--border)/0.6)] backdrop-blur-md">
      <div className="flex h-14 items-center gap-2 px-4 sm:px-6">
        <Button
          variant="ghost"
          size="icon"
          className="-ml-1 shrink-0 lg:hidden"
          onClick={() => setMobileOpen(true)}
          aria-label="打开导航菜单"
        >
          <Menu aria-hidden />
        </Button>

        {/* 面包屑只在深层页面出现；不管有没有，账号区都必须靠右 */}
        <Breadcrumb items={crumbs} className="min-w-0 flex-1" />
        <div className="flex-1 lg:hidden" aria-hidden />

        <div className="ml-auto flex shrink-0 items-center gap-1">
          <NotificationBell />

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" aria-label={`切换主题（当前${resolvedTheme === "dark" ? "深色" : "浅色"}）`}>
                {resolvedTheme === "dark" ? <Moon aria-hidden /> : <Sun aria-hidden />}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>主题</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={theme} onValueChange={(value) => setTheme(value as "light" | "dark" | "system")}>
                {themeOptions.map((option) => (
                  <DropdownMenuRadioItem key={option.value} value={option.value}>
                    <option.icon className="mr-2 size-4" aria-hidden />
                    {option.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" className="gap-2 px-2" aria-label="账号菜单">
                <span className="flex size-7 items-center justify-center rounded-full bg-muted text-muted-foreground">
                  <UserRound className="size-4" aria-hidden />
                </span>
                <span className="hidden max-w-[10rem] truncate text-body-sm font-medium sm:inline">{account.display_name}</span>
                <Badge variant={account.role === "owner" ? "default" : "secondary"} className="hidden sm:inline-flex">
                  {account.role === "owner" ? "管理员" : "租户"}
                </Badge>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuLabel>
                <div className="flex flex-col">
                  <span>{account.display_name}</span>
                  <span className="text-label normal-case font-normal text-muted-foreground">@{account.username}</span>
                </div>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => navigate("/account")}>
                <KeyRound aria-hidden />
                账号
              </DropdownMenuItem>
              <DropdownMenuItem onClick={handleLogout} disabled={logout.isPending}>
                <LogOut aria-hidden />
                退出登录
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetContent side="left" className="w-64 gap-0 p-0" aria-label="导航菜单">
          <SheetTitle className="sr-only">导航菜单</SheetTitle>
          <SidebarBrand />
          <div className="py-4">
            <SidebarNav account={account} onNavigate={() => setMobileOpen(false)} />
          </div>
        </SheetContent>
      </Sheet>
    </header>
  );
}

import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Bell, CheckCircle2, RefreshCw, Trash2, type LucideIcon } from "lucide-react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { isResourceBusy } from "@/components/shared/resource-state";
import { getSummary } from "@/lib/api/system";

const meta: Record<string, { icon: LucideIcon; title: string; to: string }> = {
  cleanup_failed: { icon: Trash2, title: "后台清理失败", to: "/operations" },
  cleanup_pending: { icon: Trash2, title: "后台清理进行中", to: "/operations" },
  config_syncing: { icon: RefreshCw, title: "还有配置在同步", to: "/operations" },
  agent_upgrade_required: { icon: AlertTriangle, title: "有机器的 Agent 需要升级", to: "/nodes" },
};

// 内容里有可点击的去向，使用菜单承载键盘与触屏交互，不能藏在 hover tooltip 中。
export function NotificationBell() {
  const summary = useQuery({
    queryKey: ["summary"], queryFn: getSummary,
    refetchInterval: (query) => isResourceBusy(query.state.data?.state) ? 1_500 : 30_000,
  });
  const items = summary.data?.attention ?? [];
  const total = items.reduce((sum, item) => sum + item.count, 0);
  const label = summary.isError ? "通知读取失败" : summary.isPending ? "正在读取通知" : total ? `${total} 项需要处理` : "没有需要处理的事项";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="relative" aria-label={label}>
          <Bell aria-hidden />
          {total || summary.isError ? <span className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-warn-ink ring-2 ring-background" aria-hidden /> : null}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72 max-w-[calc(100vw-2rem)]">
        <DropdownMenuLabel>{label}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {summary.isError ? (
          <DropdownMenuItem disabled={summary.isFetching} onSelect={(event) => { event.preventDefault(); void summary.refetch(); }}>
            <RefreshCw aria-hidden />重新读取通知
          </DropdownMenuItem>
        ) : items.length ? items.map((item) => {
          const entry = meta[item.code];
          const Icon = entry?.icon ?? AlertTriangle;
          return (
            <DropdownMenuItem key={item.code} asChild>
              <Link to={entry?.to ?? "/operations"}>
                <Icon className="text-warn-ink" aria-hidden />
                <span className="min-w-0 flex-1">{entry?.title ?? item.code}</span>
                <span className="font-mono tabular-nums text-muted-foreground">{item.count}</span>
              </Link>
            </DropdownMenuItem>
          );
        }) : <p className="flex items-center gap-2 px-2 py-3 text-body-sm text-muted-foreground"><CheckCircle2 className="size-4" aria-hidden />{summary.isPending ? "正在读取状态…" : "暂无需要处理的事项"}</p>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
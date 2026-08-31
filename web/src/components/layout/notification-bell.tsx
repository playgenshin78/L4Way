import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Bell, CheckCircle2, RefreshCw, Trash2 } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Link } from "react-router";

import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { getSummary } from "@/lib/api/system";
import { cn } from "@/lib/utils";

const meta: Record<string, { icon: LucideIcon; title: string; to: string }> = {
  cleanup_failed: { icon: Trash2, title: "后台清理失败", to: "/operations" },
  cleanup_pending: { icon: Trash2, title: "后台清理进行中", to: "/operations" },
  config_syncing: { icon: RefreshCw, title: "还有配置在同步", to: "/operations" },
  agent_upgrade_required: { icon: AlertTriangle, title: "有机器的 Agent 需要升级", to: "/nodes" },
};

/**
 * 通知只在悬停时展开，不做单独的通知页面——
 * 需要处理的事项在概览页已经有完整入口，这里只是随时能瞄一眼。
 */
export function NotificationBell() {
  const summary = useQuery({ queryKey: ["summary"], queryFn: getSummary });
  const items = summary.data?.attention ?? [];
  const total = items.reduce((sum, item) => sum + item.count, 0);

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon" className="relative" aria-label={total ? `${total} 项需要处理` : "没有需要处理的事项"}>
          <Bell aria-hidden />
          {total ? (
            <span
              className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-warn-ink ring-2 ring-background"
              aria-hidden
            />
          ) : null}
        </Button>
      </TooltipTrigger>
      <TooltipContent align="end" className="w-64 p-0">
        <div className="border-b px-3 py-2 text-body-sm font-medium">
          {total ? `${total} 项需要处理` : "没有需要处理的事项"}
        </div>
        {items.length ? (
          <ul className="flex flex-col py-1">
            {items.map((item) => {
              const entry = meta[item.code];
              const Icon = entry?.icon ?? AlertTriangle;
              return (
                <li key={item.code}>
                  <Link
                    to={entry?.to ?? "/operations"}
                    className={cn(
                      "flex items-center gap-2.5 px-3 py-2 text-body-sm transition-colors hover:bg-accent",
                    )}
                  >
                    <Icon className="size-4 shrink-0 text-warn-ink" aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{entry?.title ?? item.code}</span>
                    <span className="shrink-0 font-mono tabular-nums text-muted-foreground">{item.count}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="flex items-center gap-2 px-3 py-2.5 text-body-sm text-muted-foreground">
            <CheckCircle2 className="size-4 shrink-0 text-ok-ink" aria-hidden />
            一切正常
          </p>
        )}
      </TooltipContent>
    </Tooltip>
  );
}

import { MoreHorizontal, Server } from "lucide-react";
import { Link, useNavigate } from "react-router";

import { actionState, GuardedMenuItemLabel } from "@/components/shared/action-guard";
import { StatusDot, desiredLabels, nodeLabels, toneFor, type Tone } from "@/components/shared/resource-state";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { L4WayNode } from "@/lib/api/types";
import { cn, formatRelative } from "@/lib/utils";

/** 一行摘要：这台机器现在到底怎么样，用一句话说完 */
function summarise(node: L4WayNode): { tone: Tone; text: string } {
  if (node.node_status === "revoked") return { tone: "danger", text: "身份已吊销，不能再接入" };
  if (node.operation_status === "upgrade_required") return { tone: "danger", text: "升级 Agent 后才能继续操作" };
  if (node.node_status === "offline") return { tone: "danger", text: "机器离线，已生效的规则保持不变" };
  if (!node.configured) return { tone: "warn", text: "还需要选一个监听地址" };
  if (node.sync_status === "syncing") return { tone: "info", text: "配置正在同步" };
  if (node.sync_status === "error") return { tone: "danger", text: "配置同步失败" };
  return { tone: "ok", text: "运行正常" };
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-3">
      <span className="shrink-0 text-body-sm text-muted-foreground">{label}</span>
      <span className="min-w-0 truncate text-body-sm">{children}</span>
    </div>
  );
}

/**
 * 节点用实体卡片而不是表格行：每张卡是一台真实机器。
 * 表格把机器压成一行时，四五个状态挤在一个窄列里必然折行；
 * 一台机器给一张卡，状态、地址、版本和承载量都放得下。
 */
export function NodeCard({ node }: { node: L4WayNode }) {
  const navigate = useNavigate();
  const summary = summarise(node);
  const to = `/nodes/${encodeURIComponent(node.id)}`;
  const configure = actionState(node, "configure");
  const upgrade = actionState(node, "upgrade");
  const statusLabel = nodeLabels[node.node_status] ?? desiredLabels[node.desired_status] ?? node.node_status;

  return (
    <div
      onClick={() => navigate(to)}
      className={cn(
        "flex cursor-pointer flex-col overflow-hidden rounded-xl border bg-card shadow-raised transition-colors hover:border-line-strong has-[:focus-visible]:border-line-strong",
        summary.tone === "danger" && "border-danger-line",
        summary.tone === "warn" && "border-warn-line",
      )}
    >
      <div className="flex flex-col gap-3 p-card">
        <div className="flex min-w-0 items-center gap-2">
          <Server className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <Link
            to={to}
            onClick={(event) => event.stopPropagation()}
            className="technical-value min-w-0 flex-1 truncate rounded-sm text-body font-semibold hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {node.id}
          </Link>
          <span className="flex shrink-0 items-center gap-1.5 text-body-sm text-muted-foreground">
            <StatusDot tone={toneFor(node.node_status)} />
            {statusLabel}
          </span>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="-mr-1 size-8 shrink-0"
                aria-label={`管理节点 ${node.id}`}
                onClick={(event) => event.stopPropagation()}
              >
                <MoreHorizontal aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56" onClick={(event) => event.stopPropagation()}>
              <DropdownMenuItem onClick={() => navigate(to)}>查看详情</DropdownMenuItem>
              <DropdownMenuItem disabled={!configure.allowed} onClick={() => navigate(`${to}?tab=config`)}>
                <GuardedMenuItemLabel label={node.configured ? "编辑配置" : "完成配置"} reason={configure.reason} />
              </DropdownMenuItem>
              <DropdownMenuItem disabled={!upgrade.allowed} onClick={() => navigate(`${to}?tab=maintenance`)}>
                <GuardedMenuItemLabel label="维护与升级" reason={upgrade.reason} />
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <div className="grid gap-2 sm:grid-cols-2 sm:gap-x-6">
          <Field label="Agent">{node.agent_version ?? "尚未接入"}</Field>
          <Field label="最后通信">{formatRelative(node.last_seen_at)}</Field>
          <Field label="监听地址">
            <span className="font-mono">{node.listen_ips[0] ?? "未选择"}</span>
            {node.listen_ips.length > 1 ? <span className="text-muted-foreground"> +{node.listen_ips.length - 1}</span> : null}
          </Field>
          <Field label="承载">
            {node.lines_count} 条线路 · {node.forwards_count} 条转发
          </Field>
        </div>
      </div>

      {/* 卡片底部一条摘要，按严重度着色：扫一眼就知道哪台机器要管 */}
      <div
        className={cn(
          "flex items-center gap-2 border-t px-card py-2.5 text-body-sm",
          summary.tone === "danger" && "border-danger-line bg-danger-surface text-danger-ink",
          summary.tone === "warn" && "border-warn-line bg-warn-surface text-warn-ink",
          summary.tone === "info" && "bg-muted/40 text-muted-foreground",
          summary.tone === "ok" && "bg-muted/40 text-muted-foreground",
        )}
      >
        <StatusDot tone={summary.tone} />
        {summary.text}
      </div>
    </div>
  );
}

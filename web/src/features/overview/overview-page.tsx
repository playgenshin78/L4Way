import { useQuery } from "@tanstack/react-query";
import { ArrowLeftRight, Cable, CheckCircle2, Circle, Server, UserPlus, Users } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";

import { ErrorState } from "@/components/shared/error-state";
import { PageHeader } from "@/components/shared/page-header";
import { ForwardStatusBadge, NodeStatusBadge } from "@/components/shared/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { listForwards } from "@/lib/api/forwards";
import { formatRelative } from "@/lib/utils";
import { useMe } from "@/features/auth/hooks";
import { useNodes } from "@/features/nodes/hooks";
import { useTenants } from "@/features/tenants/hooks";
import { useLines } from "@/features/tunnels/hooks";

function StatCard({
  icon: Icon,
  label,
  value,
  sub,
  loading,
}: {
  icon: LucideIcon;
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  loading?: boolean;
}) {
  return (
    <Card>
      <CardContent className="flex items-start gap-3 p-4">
        <div className="rounded-lg bg-primary/10 p-2">
          <Icon className="h-4 w-4 text-primary" aria-hidden />
        </div>
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground">{label}</p>
          {loading ? (
            <Skeleton className="mt-1 h-6 w-20" />
          ) : (
            <p className="mt-0.5 truncate text-lg font-semibold tabular-nums">{value}</p>
          )}
          {sub ? <div className="mt-0.5 text-xs text-muted-foreground">{sub}</div> : null}
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * 概览：只使用 tenants / forwards / nodes 的真实数据。
 * 后端暂无流量趋势接口，因此不绘制图表。
 */
export function OverviewPage() {
  const { data: me } = useMe();
  const account = me?.account;

  const nodes = useNodes();
  const tenants = useTenants();
  const lines = useLines();
  const forwards = useQuery({
    queryKey: ["forwards", "list", { page: 1, page_size: 5, search: "", status: "", protocol: "" }],
    queryFn: () => listForwards({ page: 1, page_size: 5 }),
  });
  const activeForwards = useQuery({
    queryKey: ["forwards", "list", { page: 1, page_size: 1, search: "", status: "active" as const, protocol: "" }],
    queryFn: () => listForwards({ page: 1, page_size: 1, status: "active" }),
  });

  const nodeItems = nodes.data?.items ?? [];
  const onlineNodes = nodeItems.filter((n) => n.status === "online").length;
  const needsConfiguration = nodeItems.filter((n) => n.status === "needs_configuration").length;
  const setupItems = [
    { label: "接入第一台节点", description: "生成一次性安装命令，在 Linux 主机执行。", done: (nodes.data?.total ?? 0) > 0, to: "/nodes", action: "添加节点", icon: Server },
    { label: "完成节点配置", description: "设置入口/出口角色、可监听公网 IP 和容量。", done: onlineNodes > 0 && needsConfiguration === 0, to: "/nodes", action: "配置节点", icon: Server },
    { label: "创建线路", description: "固定入口、端口范围和可使用它的租户。", done: (lines.data?.length ?? 0) > 0, to: "/lines", action: "创建线路", icon: Cable },
    { label: "创建租户", description: "创建账号，再按需允许内网目标或增加禁止网段。", done: (tenants.data?.total ?? 0) > 0, to: "/tenants", action: "创建租户", icon: UserPlus },
    { label: "创建第一条转发", description: "选择线路、协议和目标地址即可开始。", done: (forwards.data?.total ?? 0) > 0, to: "/forwards", action: "新建转发", icon: ArrowLeftRight },
  ];
  const showChecklist = setupItems.some((item) => !item.done);

  return (
    <div>
      <PageHeader
        title={`你好，${account?.display_name ?? ""}`}
        description="平台运行状况一览"
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard icon={Server} label="节点数" loading={nodes.isPending} value={nodes.data?.total ?? "-"} sub={`在线 ${onlineNodes}`} />
        <StatCard icon={Server} label="在线节点" loading={nodes.isPending} value={onlineNodes} sub={`共 ${nodes.data?.total ?? "-"} 台`} />
        <StatCard icon={Users} label="租户数" loading={tenants.isPending} value={tenants.data?.total ?? "-"} />
        <StatCard icon={ArrowLeftRight} label="转发数" loading={forwards.isPending} value={forwards.data?.total ?? "-"} sub={`运行中 ${activeForwards.data?.total ?? "-"}`} />
      </div>

      {showChecklist ? (
        <Card className="mt-4 border-primary/20 bg-primary/[0.03]">
          <CardHeader className="pb-3">
            <CardTitle className="text-base">开始使用</CardTitle>
            <p className="text-sm leading-6 text-muted-foreground">按这个顺序完成，系统就能从节点接入自然走到用户转发。</p>
          </CardHeader>
          <CardContent className="grid gap-2 lg:grid-cols-5">
            {setupItems.map((item, index) => {
              const Icon = item.icon;
              const next = !item.done && setupItems.slice(0, index).every((previous) => previous.done);
              return (
                <div key={item.label} className="rounded-lg border bg-card p-3">
                  <div className="flex items-start gap-2">
                    {item.done ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden /> : <Circle className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />}
                    <div className="min-w-0">
                      <p className="text-sm font-medium">{index + 1}. {item.label}</p>
                      <p className="mt-1 text-xs leading-5 text-muted-foreground">{item.description}</p>
                    </div>
                  </div>
                  {!item.done && next ? <Button asChild size="sm" className="mt-3 w-full"><Link to={item.to}><Icon aria-hidden />{item.action}</Link></Button> : null}
                  {item.done ? <p className="mt-3 text-xs font-medium text-success">已完成</p> : !next ? <p className="mt-3 text-xs text-muted-foreground">完成上一步后继续</p> : null}
                </div>
              );
            })}
          </CardContent>
        </Card>
      ) : null}

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle>最近转发</CardTitle>
            <Link to="/forwards" className="text-xs font-medium text-primary hover:underline">
              查看全部
            </Link>
          </CardHeader>
          <CardContent>
            {forwards.isPending ? (
              <div className="space-y-2">
                {Array.from({ length: 4 }).map((_, i) => (
                  <Skeleton key={i} className="h-8 w-full" />
                ))}
              </div>
            ) : forwards.isError ? (
              <ErrorState error={forwards.error} onRetry={() => forwards.refetch()} />
            ) : forwards.data.items.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">还没有转发</p>
            ) : (
              <ul className="divide-y">
                {forwards.data.items.map((f) => (
                  <li key={f.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-2.5 text-sm">
                    <div className="min-w-0">
                      <div className="truncate font-mono text-[13px] font-medium" title={f.id}>{f.id}</div>
                      <div className="mt-0.5 break-all font-mono text-[12px] leading-5 text-muted-foreground">
                        {f.listen.address}:{f.listen.port} → {f.target.address}:{f.target.port}
                      </div>
                    </div>
                    <ForwardStatusBadge status={f.status} />
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle>节点状态</CardTitle>
            <Link to="/nodes" className="text-xs font-medium text-primary hover:underline">
              查看全部
            </Link>
          </CardHeader>
          <CardContent>
            {nodes.isPending ? (
              <div className="space-y-2">
                {Array.from({ length: 4 }).map((_, i) => (
                  <Skeleton key={i} className="h-8 w-full" />
                ))}
              </div>
            ) : nodes.isError ? (
              <ErrorState error={nodes.error} onRetry={() => nodes.refetch()} />
            ) : nodeItems.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                还没有节点
              </p>
            ) : (
              <ul className="divide-y">
                {nodeItems.slice(0, 5).map((n) => (
                  <li key={n.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-2.5 text-sm">
                    <div className="min-w-0">
                      <div className="truncate font-mono text-[13px] font-medium" title={n.id}>{n.id}</div>
                      <div className="mt-0.5 truncate text-xs text-muted-foreground">
                        {n.agent_version ?? "未注册"} · {formatRelative(n.last_seen_at)}
                      </div>
                    </div>
                    <NodeStatusBadge status={n.status} />
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

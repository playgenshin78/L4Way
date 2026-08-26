import { AlertTriangle, ArrowLeftRight, Cable, CheckCircle2, ChevronRight, Circle, ListChecks, Server, Users } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";

import { Callout } from "@/components/shared/callout";
import { ErrorState } from "@/components/shared/error-state";
import { PageBody } from "@/components/shared/layout";
import { PageHeader } from "@/components/shared/page-header";
import { isResourceBusy, ResourceStatePanel } from "@/components/shared/resource-state";
import { Stat, StatGroup } from "@/components/shared/stat";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { getSummary } from "@/lib/api/system";
import { cn } from "@/lib/utils";

const attentionLabels: Record<string, string> = {
  cleanup_failed: "后台清理失败",
  cleanup_pending: "后台清理进行中",
  config_syncing: "配置仍在同步",
  agent_upgrade_required: "节点 Agent 需要升级",
};

const quickLinks = [
  ["查看节点与 Agent", "/nodes"],
  ["管理线路资源", "/lines"],
  ["管理业务转发", "/forwards"],
  ["追踪后台任务", "/operations"],
] as const;

export function OverviewPage() {
  const summary = useQuery({
    queryKey: ["summary"],
    queryFn: getSummary,
    refetchInterval: (query) => (isResourceBusy(query.state.data?.state) ? 1_500 : 30_000),
  });

  if (summary.isPending) {
    return (
      <PageBody>
        <PageHeader title="概览" description="平台运行状态与需要处理的事项" />
        <StatGroup>
          {Array.from({ length: 4 }).map((_, index) => (
            <Skeleton key={index} className="h-[8.5rem]" />
          ))}
        </StatGroup>
        <Skeleton className="h-64" />
      </PageBody>
    );
  }

  if (summary.isError) {
    return (
      <PageBody>
        <PageHeader title="概览" />
        <ErrorState error={summary.error} onRetry={() => summary.refetch()} />
      </PageBody>
    );
  }

  const data = summary.data;
  const counts = data.counts;
  const setupComplete = (counts.nodes_total ?? 0) > 0 && counts.lines_total > 0 && counts.forwards_total > 0;
  const setupSteps = [
    { label: "接入节点", done: (counts.nodes_total ?? 0) > 0, to: "/nodes", description: "在 Linux 主机安装 L4Way Agent。" },
    {
      label: "完成节点配置",
      done: (counts.nodes_total ?? 0) > 0 && (counts.nodes_needing_configuration ?? 0) === 0,
      to: "/nodes",
      description: "选择 Agent 观测到的节点接收地址；角色和容量保留默认即可。",
    },
    {
      label: "创建线路",
      done: counts.lines_total > 0,
      to: "/lines",
      description: "定义客户端访问地址、节点接收地址与端口池。中转线路需先在节点页建立节点连接。",
    },
    { label: "创建转发", done: counts.forwards_total > 0, to: "/forwards", description: "选择线路、协议、入口端口和目标地址。" },
  ];
  const nextIndex = setupSteps.findIndex((step) => !step.done);

  return (
    <PageBody>
      <PageHeader
        title="概览"
        description="这里展示 Controller 的权威汇总；在线心跳、配置同步和业务可达性彼此独立。"
        actions={
          data.attention.length ? (
            <Button asChild variant="outline">
              <Link to="/operations">
                <ListChecks aria-hidden />
                查看后台任务
              </Link>
            </Button>
          ) : undefined
        }
      />

      <StatGroup>
        <Stat
          icon={Server}
          tone="accent"
          label="节点"
          value={counts.nodes_total ?? 0}
          note={`${counts.nodes_online ?? 0} 在线 · ${counts.nodes_needing_configuration ?? 0} 待配置`}
        />
        <Stat icon={Cable} label="线路" value={counts.lines_total} note="Owner 提供的访问入口与端口资源" />
        <Stat icon={ArrowLeftRight} label="转发" value={counts.forwards_total} note="当前可见的业务转发规则" />
        <Stat
          icon={Users}
          label="租户"
          value={counts.tenants_total}
          note={`${counts.cleanup_pending} 项清理中 · ${counts.cleanup_failed} 项失败`}
        />
      </StatGroup>

      {data.attention.length ? (
        <Callout tone="warn" icon={AlertTriangle} title="需要处理">
          <ul className="mt-1 grid gap-inline sm:grid-cols-2">
            {data.attention.map((item) => (
              <li
                key={item.code}
                className="flex items-center justify-between gap-3 rounded-lg border border-warn-line bg-surface-raised px-3 py-2 text-body"
              >
                <span>{attentionLabels[item.code] ?? item.code}</span>
                <span className="rounded-full bg-warn-surface px-2 py-0.5 font-mono text-body-sm font-semibold tabular-nums text-warn-ink">
                  {item.count}
                </span>
              </li>
            ))}
          </ul>
        </Callout>
      ) : null}

      {!setupComplete ? (
        <Card className="border-primary-line">
          <CardHeader>
            <CardTitle>开始使用</CardTitle>
            <p className="text-body-sm text-muted-foreground">
              按 节点 → 线路 → 转发 的顺序完成基础配置。高级拓扑只在需要中转时出现。
            </p>
          </CardHeader>
          <CardContent className="grid gap-field lg:grid-cols-4">
            {setupSteps.map((step, index) => {
              const isNext = index === nextIndex;
              return (
                <div
                  key={step.label}
                  className={cn(
                    "flex flex-col rounded-xl border p-card",
                    isNext ? "border-primary-line bg-primary-soft" : step.done ? "bg-muted/40" : "",
                  )}
                >
                  <div className="flex items-center gap-2">
                    {step.done ? (
                      <CheckCircle2 className="size-4 shrink-0 text-ok-ink" aria-hidden />
                    ) : (
                      <Circle className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                    )}
                    <p className="text-body font-semibold">
                      {index + 1}. {step.label}
                    </p>
                  </div>
                  <p className="mt-2 flex-1 text-body-sm text-muted-foreground">{step.description}</p>
                  {isNext ? (
                    <Button asChild size="sm" className="mt-field w-full">
                      <Link to={step.to}>
                        继续
                        <ChevronRight aria-hidden />
                      </Link>
                    </Button>
                  ) : (
                    <p className={cn("mt-field text-body-sm font-medium", step.done ? "text-ok-ink" : "text-muted-foreground")}>
                      {step.done ? "已完成" : "等待前置步骤"}
                    </p>
                  )}
                </div>
              );
            })}
          </CardContent>
        </Card>
      ) : null}

      <div className="grid gap-card lg:grid-cols-[minmax(0,1.35fr)_minmax(18rem,.65fr)]">
        <Card>
          <CardHeader>
            <CardTitle>平台状态</CardTitle>
          </CardHeader>
          <CardContent>
            <ResourceStatePanel state={data.state} className="border-0 bg-transparent p-0" />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>日常入口</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-1">
            {quickLinks.map(([label, to]) => (
              <Button key={to} asChild variant="ghost" className="w-full justify-between">
                <Link to={to}>
                  {label}
                  <ChevronRight aria-hidden />
                </Link>
              </Button>
            ))}
          </CardContent>
        </Card>
      </div>
    </PageBody>
  );
}

import { AlertTriangle, ArrowLeftRight, Cable, CheckCircle2, ChevronRight, Circle, ListChecks, RefreshCw, Server, Trash2 } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import type { LucideIcon } from "lucide-react";

import { ErrorState } from "@/components/shared/error-state";
import { PageBody } from "@/components/shared/layout";
import { PageHeader } from "@/components/shared/page-header";
import { isResourceBusy, ResourceStatePanel, StatusDot } from "@/components/shared/resource-state";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { actionLabel, AuditResultTag } from "@/features/audit/audit-page";
import { getSummary, listAudit } from "@/lib/api/system";
import { cn, formatDateTime } from "@/lib/utils";

/** 每条待办说清三件事：出了什么、影响什么、去哪里处理 */
const attentionMeta: Record<string, { icon: LucideIcon; title: string; impact: string; to: string; action: string }> = {
  cleanup_failed: { icon: Trash2, title: "后台清理失败", impact: "离线机器上可能还留着旧规则", to: "/operations", action: "查看任务" },
  cleanup_pending: { icon: Trash2, title: "后台清理进行中", impact: "端口要等清理完成才会释放", to: "/operations", action: "查看任务" },
  config_syncing: { icon: RefreshCw, title: "还有配置在同步", impact: "改动尚未在机器上生效", to: "/operations", action: "查看任务" },
  agent_upgrade_required: { icon: AlertTriangle, title: "有机器的 Agent 需要升级", impact: "部分操作在升级前无法执行", to: "/nodes", action: "查看节点" },
};

function MetricSegment({
  icon: Icon,
  label,
  value,
  note,
  tone,
}: {
  icon: LucideIcon;
  label: string;
  value: number;
  /** 只在真有状态可说时给。没有健康数据就别写「入口资源」这种把标题重说一遍的话 */
  note?: string;
  tone?: "ok" | "warn" | "neutral";
}) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-3 px-card py-3.5">
      <span className="rounded-md bg-muted p-2 text-muted-foreground">
        <Icon className="size-4" aria-hidden />
      </span>
      <div className="min-w-0">
        <p className="text-label text-muted-foreground">{label}</p>
        {/*
          * 整体按视觉中线对齐，不用 items-baseline。
          * 基线对齐会把小字这一组按它自己的基线钉在 22px 数字的基线上，
          * 那颗 6px 的圆点于是沉到数字底边，看着像掉下去了。
          */}
        <p className="mt-0.5 flex items-center gap-2">
          <span className="text-title leading-none tabular-nums">{value}</span>
          {note ? (
            <span className="flex min-w-0 items-center gap-1.5 text-body-sm leading-none text-muted-foreground">
              <StatusDot tone={tone ?? "neutral"} />
              <span className="truncate">{note}</span>
            </span>
          ) : null}
        </p>
      </div>
    </div>
  );
}

export function OverviewPage() {
  const summary = useQuery({
    queryKey: ["summary"],
    queryFn: getSummary,
    refetchInterval: (query) => (isResourceBusy(query.state.data?.state) ? 1_500 : 30_000),
  });
  const recent = useQuery({ queryKey: ["audit", "recent"], queryFn: () => listAudit({ page: 1, page_size: 8 }), refetchInterval: 30_000 });

  if (summary.isPending) {
    return (
      <PageBody>
        <PageHeader title="概览" query={summary} />
        <Skeleton className="h-20" />
        <div className="grid gap-card lg:grid-cols-2">
          <Skeleton className="h-64" />
          <Skeleton className="h-64" />
        </div>
      </PageBody>
    );
  }

  if (summary.isError && !summary.data) {
    return (
      <PageBody>
        <PageHeader title="概览" query={summary} />
        <ErrorState error={summary.error} onRetry={() => summary.refetch()} />
      </PageBody>
    );
  }

  const data = summary.data!;
  const counts = data.counts;
  const nodesTotal = counts.nodes_total ?? 0;
  const nodesOnline = counts.nodes_online ?? 0;
  const needsConfig = counts.nodes_needing_configuration ?? 0;
  const pendingJobs = counts.cleanup_pending ?? 0;
  const failedJobs = counts.cleanup_failed ?? 0;
  const setupComplete = nodesTotal > 0 && counts.lines_total > 0 && counts.forwards_total > 0;
  const setupSteps = [
    { label: "接入节点", done: nodesTotal > 0, to: "/nodes", description: "在一台 Linux 机器上装好 L4Way Agent。", detail: `已接入 ${nodesTotal} 台机器` },
    {
      label: "完成节点配置",
      done: nodesTotal > 0 && needsConfig === 0,
      to: "/nodes",
      description: "选一个这台机器要监听的地址，其余保持默认即可。",
      detail: needsConfig ? `还有 ${needsConfig} 台待配置` : "全部已配置",
    },
    {
      label: "创建线路",
      done: counts.lines_total > 0,
      to: "/lines",
      description: "填好用户连接的地址、机器监听的地址和可用端口范围。",
      detail: `已配置 ${counts.lines_total} 条线路`,
    },
    { label: "创建转发", done: counts.forwards_total > 0, to: "/forwards", description: "选择线路、协议、入口端口和目标地址。", detail: `已创建 ${counts.forwards_total} 条转发` },
  ];
  const nextIndex = setupSteps.findIndex((step) => !step.done);
  const events = recent.data?.items ?? [];

  return (
    <PageBody>
      <PageHeader title="概览" query={summary} />

      {/* 指标压成一条横带：四张大卡片占掉半屏高度，读到的信息还不如这一行多 */}
      <div className="flex flex-col divide-y rounded-xl border bg-card shadow-raised sm:flex-row sm:divide-x sm:divide-y-0">
        <MetricSegment icon={Server} label="节点" value={nodesTotal} note={`${nodesOnline} 在线`} tone={needsConfig || nodesOnline < nodesTotal ? "warn" : "ok"} />
        <MetricSegment icon={Cable} label="线路" value={counts.lines_total ?? 0} note={counts.lines_unhealthy ? `${counts.lines_unhealthy} 条异常` : "全部正常"} tone={counts.lines_unhealthy ? "warn" : "ok"} />
        <MetricSegment icon={ArrowLeftRight} label="转发" value={counts.forwards_total ?? 0} note={`${counts.forwards_running} 条运行中`} tone={counts.forwards_running === counts.forwards_total ? "ok" : "neutral"} />
        <MetricSegment
          icon={ListChecks}
          label="后台任务"
          value={pendingJobs + failedJobs}
          note={failedJobs ? `${failedJobs} 项失败` : pendingJobs ? `${pendingJobs} 项进行中` : "无积压"}
          tone={failedJobs ? "warn" : pendingJobs ? "neutral" : "ok"}
        />
      </div>

      {/*
       * 两张待办卡并排，宽表单独占一行。
       * 把最近活动挤进半栏时容器只剩 780px，四列的表会掉进卡片模式、
       * 一行涨到 149px。表就该是表，宽度不够就该给它整行。
       *
       * items-start 而不是 stretch：待办只有一条时把卡拉到和右边一样高，
       * 卡里就空出一大片，看着像内容没加载出来。卡片之间空着才像布局。
       */}
      <div className="grid gap-card lg:grid-cols-2 lg:items-start">
        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle>需要处理</CardTitle>
            {data.attention.length ? (
              /* -mr-2 抵掉 ghost 按钮自己的 px-3：不这样按钮文字会比标题多缩 12px */
              <Button asChild variant="ghost" size="sm" className="-mr-2">
                <Link to="/operations">
                  <ListChecks aria-hidden />
                  后台任务
                </Link>
              </Button>
            ) : null}
          </CardHeader>
          <CardContent className="pt-0">
            {data.attention.length ? (
              <ul className="divide-y">
                {data.attention.map((item) => {
                  const meta = attentionMeta[item.code];
                  const Icon = meta?.icon ?? AlertTriangle;
                  return (
                    <li key={item.code} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
                      <span className="shrink-0 rounded-md border border-warn-line bg-warn-surface p-1.5 text-warn-ink">
                        <Icon className="size-4" aria-hidden />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-body font-medium">
                          {meta?.title ?? item.code}
                          <span className="ml-1.5 font-mono tabular-nums text-muted-foreground">{item.count}</span>
                        </p>
                        <p className="text-body-sm text-muted-foreground">{meta?.impact ?? "打开操作记录查看详情"}</p>
                      </div>
                      <Button asChild variant="ghost" size="sm" className="shrink-0">
                        <Link to={meta?.to ?? "/operations"}>
                          {meta?.action ?? "查看"}
                          <ChevronRight aria-hidden />
                        </Link>
                      </Button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <div className="flex items-center gap-2.5 py-2 text-body-sm text-muted-foreground">
                <CheckCircle2 className="size-4 shrink-0 text-ok-ink" aria-hidden />
                当前没有需要处理的事项。
              </div>
            )}
          </CardContent>
        </Card>

        {/* 没配置完时是引导清单，配置完之后换成平台状态，这个位置不空着 */}
        <Card>
          <CardHeader>
            <CardTitle>{setupComplete ? "平台状态" : "开始使用"}</CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            {setupComplete ? (
              <ResourceStatePanel
                state={data.state}
                className="border-0 bg-transparent p-0"
                /* 限制原因左边「需要处理」已经逐条列过、还带着入口，一屏里不说两遍 */
                showBlockedReasons={false}
              />
            ) : (
              <ol className="flex flex-col">
                {setupSteps.map((step, index) => {
                  const isNext = index === nextIndex;
                  return (
                    <li key={step.label} className="flex gap-3 pb-4 last:pb-0">
                      <div className="flex flex-col items-center">
                        {step.done ? (
                          <CheckCircle2 className="size-5 shrink-0 text-ok-ink" aria-hidden />
                        ) : (
                          <Circle className={cn("size-5 shrink-0", isNext ? "text-primary" : "text-muted-foreground")} aria-hidden />
                        )}
                        {index < setupSteps.length - 1 ? <span className="mt-1 w-px flex-1 bg-border" aria-hidden /> : null}
                      </div>
                      <div className="min-w-0 flex-1 pb-1">
                        <p className={cn("text-body font-medium", !step.done && !isNext && "text-muted-foreground")}>{step.label}</p>
                        <p className="mt-0.5 text-body-sm text-muted-foreground">{step.done ? step.detail : step.description}</p>
                        {isNext ? (
                          <Button asChild size="sm" variant="outline" className="mt-2">
                            <Link to={step.to}>
                              继续
                              <ChevronRight aria-hidden />
                            </Link>
                          </Button>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </CardContent>
        </Card>
      </div>

      {/* 最近活动整宽独占一行：四列在这里始终有 1000px 以上，不会掉进卡片模式 */}
      <Card>
        <CardHeader className="flex-row items-center justify-between">
          <CardTitle>最近活动</CardTitle>
          <Button asChild variant="ghost" size="sm" className="-mr-2">
            <Link to="/audit">
              查看审计
              <ChevronRight aria-hidden />
            </Link>
          </Button>
        </CardHeader>
        <CardContent className="pt-0">
          {recent.isPending ? (
            <div className="flex flex-col gap-2">
              {Array.from({ length: 6 }).map((_, index) => (
                <Skeleton key={index} className="h-9" />
              ))}
            </div>
          ) : recent.isError ? (
            <ErrorState title="无法读取最近活动" error={recent.error} onRetry={() => recent.refetch()} />
          ) : events.length ? (
            <Table className="responsive-card-table">
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[22%]">时间</TableHead>
                  <TableHead className="w-[26%]">操作</TableHead>
                  <TableHead className="w-[36%]">对象</TableHead>
                  <TableHead className="w-[16%]">结果</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {events.map((event) => (
                  <TableRow key={event.id}>
                    <TableCell data-label="时间" className="technical-value text-muted-foreground">{formatDateTime(event.created_at)}</TableCell>
                    <TableCell data-label="操作" data-card-primary="true">{actionLabel(event.action)}</TableCell>
                    <TableCell data-label="对象" className="technical-value truncate text-muted-foreground">{event.resource_name || event.resource_id || "—"}</TableCell>
                    <TableCell data-label="结果">
                      {/* 和审计页同一个组件：同一个字段不该在两处长成两个样子 */}
                      <AuditResultTag result={event.result} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <p className="py-2 text-body-sm text-muted-foreground">还没有操作记录。</p>
          )}
        </CardContent>
      </Card>
    </PageBody>
  );
}

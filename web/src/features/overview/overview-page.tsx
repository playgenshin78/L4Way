import { AlertTriangle, ArrowLeftRight, Cable, CheckCircle2, ChevronRight, Circle, ListChecks, Server, Users } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";

import { ErrorState } from "@/components/shared/error-state";
import { PageHeader } from "@/components/shared/page-header";
import { isResourceBusy, ResourceStatePanel } from "@/components/shared/resource-state";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { getSummary } from "@/lib/api/system";

const attentionLabels: Record<string, string> = {
  cleanup_failed: "后台清理失败",
  cleanup_pending: "后台清理进行中",
  config_syncing: "配置仍在同步",
  agent_upgrade_required: "节点 Agent 需要升级",
};

function MetricCard({ label, value, note, icon: Icon }: { label: string; value?: number; note: string; icon: typeof Server }) {
  return (
    <Card className="metric-card">
      <CardContent className="p-4 sm:p-5">
        <div className="flex items-start justify-between gap-3">
          <div><p className="text-sm text-muted-foreground">{label}</p><p className="mt-2 text-3xl font-semibold tabular-nums tracking-tight">{value ?? 0}</p></div>
          <span className="rounded-lg bg-primary/10 p-2 text-primary"><Icon className="size-4" aria-hidden /></span>
        </div>
        <p className="mt-3 text-xs leading-5 text-muted-foreground">{note}</p>
      </CardContent>
    </Card>
  );
}

export function OverviewPage() {
  const summary = useQuery({
    queryKey: ["summary"],
    queryFn: getSummary,
    refetchInterval: (query) => isResourceBusy(query.state.data?.state) ? 1_500 : 30_000,
  });

  if (summary.isPending) {
    return <div><PageHeader title="概览" description="平台运行状态与需要处理的事项" /><div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{Array.from({ length: 4 }).map((_, index) => <Skeleton key={index} className="h-36" />)}</div><Skeleton className="mt-4 h-64" /></div>;
  }
  if (summary.isError) return <div><PageHeader title="概览" /><ErrorState error={summary.error} onRetry={() => summary.refetch()} /></div>;

  const data = summary.data;
  const counts = data.counts;
  const setupComplete = (counts.nodes_total ?? 0) > 0 && counts.lines_total > 0 && counts.forwards_total > 0;
  const setupSteps = [
    { label: "接入节点", done: (counts.nodes_total ?? 0) > 0, to: "/nodes", description: "在 Linux 主机安装 L4Way Agent。" },
    { label: "完成节点配置", done: (counts.nodes_total ?? 0) > 0 && (counts.nodes_needing_configuration ?? 0) === 0, to: "/nodes", description: "选择 Agent 观测到的节点接收地址；角色和容量保留默认即可。" },
    { label: "创建线路", done: counts.lines_total > 0, to: "/lines", description: "定义客户端访问地址、节点接收地址与端口池。中转线路需先在节点页建立节点连接。" },
    { label: "创建转发", done: counts.forwards_total > 0, to: "/forwards", description: "选择线路、协议、入口端口和目标地址。" },
  ];
  const nextIndex = setupSteps.findIndex((step) => !step.done);

  return (
    <div>
      <PageHeader
        title="概览"
        description="这里展示 Controller 的权威汇总；在线心跳、配置同步和业务可达性彼此独立。"
        actions={data.attention.length ? <Button asChild variant="outline"><Link to="/operations"><ListChecks aria-hidden />查看后台任务</Link></Button> : undefined}
      />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard icon={Server} label="节点" value={counts.nodes_total} note={`${counts.nodes_online ?? 0} 在线 · ${counts.nodes_needing_configuration ?? 0} 待配置`} />
        <MetricCard icon={Cable} label="线路" value={counts.lines_total} note="Owner 提供的访问入口与端口资源" />
        <MetricCard icon={ArrowLeftRight} label="转发" value={counts.forwards_total} note="当前可见的业务转发规则" />
        <MetricCard icon={Users} label="租户" value={counts.tenants_total} note={`${counts.cleanup_pending} 项清理中 · ${counts.cleanup_failed} 项失败`} />
      </div>

      {data.attention.length ? (
        <section className="mt-4 rounded-xl border border-warning/30 bg-warning/5 p-4" aria-labelledby="attention-title">
          <div className="flex items-start gap-3"><AlertTriangle className="mt-0.5 size-5 shrink-0 text-warning" aria-hidden /><div className="min-w-0 flex-1"><h2 id="attention-title" className="text-sm font-semibold">需要处理</h2><ul className="mt-2 grid gap-2 sm:grid-cols-2">{data.attention.map((item) => <li key={item.code} className="flex items-center justify-between rounded-lg border bg-background/70 px-3 py-2 text-sm"><span>{attentionLabels[item.code] ?? item.code}</span><span className="rounded-full bg-warning/10 px-2 py-0.5 font-medium tabular-nums text-warning">{item.count}</span></li>)}</ul></div></div>
        </section>
      ) : null}

      {!setupComplete ? (
        <Card className="mt-4 border-primary/20">
          <CardHeader><CardTitle>开始使用</CardTitle><p className="text-sm leading-6 text-muted-foreground">按 Node → Line → Forward 的顺序完成基础配置。高级拓扑只在需要中转时出现。</p></CardHeader>
          <CardContent className="grid gap-2 lg:grid-cols-4">
            {setupSteps.map((step, index) => (
              <div key={step.label} className={index === nextIndex ? "rounded-xl border border-primary/30 bg-primary/[0.035] p-4" : "rounded-xl border p-4"}>
                <div className="flex items-center gap-2">{step.done ? <CheckCircle2 className="size-4 text-success" aria-hidden /> : <Circle className="size-4 text-muted-foreground" aria-hidden />}<p className="text-sm font-semibold">{index + 1}. {step.label}</p></div>
                <p className="mt-2 text-xs leading-5 text-muted-foreground">{step.description}</p>
                {index === nextIndex ? <Button asChild size="sm" className="mt-3 w-full"><Link to={step.to}>继续<ChevronRight aria-hidden /></Link></Button> : step.done ? <p className="mt-3 text-xs font-medium text-success">已完成</p> : <p className="mt-3 text-xs text-muted-foreground">等待前置步骤</p>}
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}

      <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1.35fr)_minmax(18rem,.65fr)]">
        <Card><CardHeader><CardTitle>平台状态</CardTitle></CardHeader><CardContent><ResourceStatePanel state={data.state} className="border-0 bg-transparent p-0" /></CardContent></Card>
        <Card><CardHeader><CardTitle>日常入口</CardTitle></CardHeader><CardContent className="space-y-2">{[
          ["查看节点与 Agent", "/nodes"], ["管理线路资源", "/lines"], ["管理业务转发", "/forwards"], ["追踪后台任务", "/operations"],
        ].map(([label, to]) => <Button key={to} asChild variant="ghost" className="w-full justify-between"><Link to={to}>{label}<ChevronRight aria-hidden /></Link></Button>)}</CardContent></Card>
      </div>
    </div>
  );
}

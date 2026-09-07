import { useQuery } from "@tanstack/react-query";
import { Activity } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import { DataTablePagination } from "@/components/shared/data-table-pagination";
import { EmptyState } from "@/components/shared/empty-state";
import { ErrorState } from "@/components/shared/error-state";
import { PageBody } from "@/components/shared/layout";
import { PageHeader } from "@/components/shared/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useMe } from "@/features/auth/hooks";
import { getUsage } from "@/lib/api/system";
import type { UsageByForward, UsageByLine, UsageByNode, UsageByTenant } from "@/lib/api/types";
import { formatBytes, formatDate } from "@/lib/utils";

type RangeDays = 7 | 30 | 90;
type BreakdownView = "forward" | "line" | "node" | "tenant";
type BreakdownItem = UsageByForward | UsageByLine | UsageByNode | UsageByTenant;

function formatTrendDate(value?: string) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric" }).format(date);
}

function UsageChartTooltip({
  active,
  label,
  payload,
}: {
  active?: boolean;
  label?: string;
  payload?: Array<{ value?: number | string; payload?: { upload_bytes?: number; download_bytes?: number; bytes?: number } }>;
}) {
  if (!active || !payload?.length) return null;
  const point = payload[0]?.payload;
  return (
    <div className="min-w-40 rounded-lg border bg-popover px-3 py-2 text-popover-foreground shadow-overlay">
      <p className="text-body-sm text-muted-foreground">{formatTrendDate(label)}</p>
      <div className="mt-1 flex items-center justify-between gap-4 text-body">
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-primary" aria-hidden />
          合计
        </span>
        <span className="font-mono font-medium tabular-nums">{formatBytes(Number(point?.bytes ?? payload[0]?.value ?? 0))}</span>
      </div>
      <div className="mt-2 space-y-1 border-t pt-2 text-body-sm text-muted-foreground">
        <div className="flex justify-between gap-4"><span>客户端 → 目标</span><span className="font-mono tabular-nums">{formatBytes(Number(point?.upload_bytes ?? 0))}</span></div>
        <div className="flex justify-between gap-4"><span>目标 → 客户端</span><span className="font-mono tabular-nums">{formatBytes(Number(point?.download_bytes ?? 0))}</span></div>
      </div>
    </div>
  );
}

/* 说明文字去掉了：选中的页签就是「按什么分组」，第一列的表头就是分组本身 */
function breakdownMeta(view: BreakdownView) {
  switch (view) {
    case "line":
      return { title: "线路", emptyTitle: "暂无线路流量" };
    case "node":
      return { title: "节点", emptyTitle: "暂无节点流量" };
    case "tenant":
      return { title: "租户", emptyTitle: "暂无租户流量" };
    default:
      return { title: "转发", emptyTitle: "暂无转发流量" };
  }
}

function breakdownIdentifier(view: BreakdownView, item: BreakdownItem) {
  if (view === "forward" && "forward_id" in item) return item.forward_id;
  if (view === "line" && "line_id" in item) return item.line_id;
  if (view === "node" && "node_id" in item) return item.node_id;
  if (view === "tenant" && "tenant_id" in item) return item.tenant_id;
  return "";
}

/** 一个标签、一个数字。指标条上的四张卡必须严格同构，否则高度对不齐 */
function UsageMetric({ label, value }: { label: string; value: string }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-body">{label}</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="text-metric tabular-nums">{value}</div>
      </CardContent>
    </Card>
  );
}

export function UsagePage() {
  const { data: me } = useMe();
  const isOwner = me?.account.role === "owner";
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedForwardID = searchParams.get("forward") ?? "";
  const [days, setDays] = useState<RangeDays>(30);
  const [breakdown, setBreakdown] = useState<BreakdownView>("forward");
  const [breakdownPage, setBreakdownPage] = useState(1);
  const [breakdownPageSize, setBreakdownPageSize] = useState(10);
  const usage = useQuery({
    queryKey: ["usage", days],
    queryFn: () => getUsage(days),
    refetchInterval: 30_000,
  });

  const data = usage.data;
  const accountScope = data?.scope === "account";
  const quotaPercent =
    data?.quota.quota_bytes && data.quota.quota_bytes > 0
      ? Math.min(100, (data.quota.used_bytes / data.quota.quota_bytes) * 100)
      : 0;
  const periodBytes = data?.series.reduce((total, point) => total + point.bytes, 0) ?? 0;
  const periodUploadBytes = data?.series.reduce((total, point) => total + point.upload_bytes, 0) ?? 0;
  const periodDownloadBytes = data?.series.reduce((total, point) => total + point.download_bytes, 0) ?? 0;
  const dailyAverage = data?.series.length ? periodBytes / data.series.length : 0;
  const hasTrend = Boolean(data?.series.some((point) => point.bytes > 0));
  const breakdownItems = useMemo<BreakdownItem[]>(() => {
    if (!data) return [];
    if (breakdown === "line") return data.by_line;
    if (breakdown === "node") return isOwner ? data.by_node : [];
    if (breakdown === "tenant") return isOwner ? data.by_tenant : [];
    return data.by_forward;
  }, [breakdown, data, isOwner]);
  const scopedBreakdownItems = useMemo(
    () => (breakdown === "forward" && selectedForwardID ? breakdownItems.filter((item) => "forward_id" in item && item.forward_id === selectedForwardID) : breakdownItems),
    [breakdown, breakdownItems, selectedForwardID],
  );
  const meta = breakdownMeta(breakdown);
  const totalBreakdownPages = Math.max(1, Math.ceil(scopedBreakdownItems.length / breakdownPageSize));
  const visibleBreakdownPage = Math.min(breakdownPage, totalBreakdownPages);
  const visibleBreakdown = scopedBreakdownItems.slice(
    (visibleBreakdownPage - 1) * breakdownPageSize,
    visibleBreakdownPage * breakdownPageSize,
  );

  function selectBreakdown(next: string) {
    setBreakdown(next as BreakdownView);
    setBreakdownPage(1);
  }

  useEffect(() => {
    if (selectedForwardID) {
      setBreakdown("forward");
      setBreakdownPage(1);
    }
  }, [selectedForwardID]);

  function clearForwardFilter() {
    const next = new URLSearchParams(searchParams);
    next.delete("forward");
    next.delete("scope");
    setSearchParams(next);
  }

  return (
    <PageBody>
      <PageHeader
        title="流量"
        query={usage}
        description={selectedForwardID ? "上方总览统计整个账号；所选转发仅筛选下方的转发明细。" : "总览与分类明细按所选时间范围统计；账号额度单独显示。"}
        actions={
          <div className="flex gap-1" aria-label="统计时间范围">
            {([7, 30, 90] as RangeDays[]).map((value) => (
              <Button
                key={value}
                size="sm"
                variant={days === value ? "default" : "outline"}
                aria-pressed={days === value}
                onClick={() => {
                  setDays(value);
                  setBreakdownPage(1);
                }}
              >
                {value} 天
              </Button>
            ))}
          </div>
        }
      />

      {usage.isPending ? (
        <div className="space-y-3">
          <Skeleton className="h-56 w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
      ) : usage.isError && !data ? (
        <ErrorState error={usage.error} onRetry={() => usage.refetch()} />
      ) : data ? (
        <>
          {accountScope ? (
            <>
              {/*
               * 和管理员那条指标带同一个写法：四张同构卡，一个标签一个数字。
               * 原来第一张里嵌了配额条和方向拆分，把另外两张按同一高度撑开，
               * 底下各空两百多像素。配额是这里唯一的例外，它要一根进度条。
               */}
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-body">
                      {data.quota.mode === "monthly" ? "本月流量额度" : data.quota.mode === "lifetime" ? "累计流量额度" : "账号历史累计"}
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="text-metric tabular-nums">{formatBytes(data.quota.used_bytes)}</div>
                    {data.quota.quota_bytes ? (
                      <>
                        <Progress className="mt-3" value={quotaPercent} />
                        <p className="mt-2 text-body-sm text-muted-foreground">
                          配额 {formatBytes(data.quota.quota_bytes)} · {quotaPercent.toFixed(1)}%
                        </p>
                      </>
                    ) : null}
                  </CardContent>
                </Card>
                <UsageMetric label="客户端 → 目标" value={formatBytes(data.quota.upload_bytes)} />
                <UsageMetric label="目标 → 客户端" value={formatBytes(data.quota.download_bytes)} />
                <UsageMetric label="带宽上限" value={data.rate_limit_mbps === null ? "不限" : `${data.rate_limit_mbps} Mbps`} />
              </div>

              {/* 到期日不跟着上面的周期走，和管理员页的历史累计一样放在带外面 */}
              <p className="mt-3 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-body-sm text-muted-foreground">
                <span>
                  账号到期 <span className="tabular-nums text-foreground">{data.expires_at ? formatDate(data.expires_at) : "长期有效"}</span>
                </span>
                {data.expires_at ? <span>到期后转发会自动暂停</span> : null}
                {data.quota.mode === "monthly" ? <span>额度按 UTC 自然月重置</span> : null}
              </p>
            </>
          ) : (
            <>
              {/*
               * 四张一模一样的卡：一个标题、一个数字，没有说明文字。
               * 之前第一张里嵌了方向拆分和三行解释，把另外两张按同一高度撑开、
               * 底下各空两百多像素——不是卡片不够高，是那张卡装了别人的内容。
               * 这四个数字全部受右上角 7 / 30 / 90 天控制，口径一致，不用逐张交代。
               */}
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <UsageMetric label="所选周期用量" value={formatBytes(periodBytes)} />
                <UsageMetric label="客户端 → 目标" value={formatBytes(periodUploadBytes)} />
                <UsageMetric label="目标 → 客户端" value={formatBytes(periodDownloadBytes)} />
                <UsageMetric label="日均用量" value={formatBytes(dailyAverage)} />
              </div>

              {/* 历史累计不跟着周期走，所以放在这条带外面单独说，一行讲完 */}
              <p className="mt-3 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-body-sm text-muted-foreground">
                <span>
                  历史累计 <span className="font-mono tabular-nums text-foreground">{formatBytes(data.history.used_bytes)}</span>
                </span>
                <span>
                  客户端 → 目标 <span className="font-mono tabular-nums">{formatBytes(data.history.upload_bytes)}</span>
                </span>
                <span>
                  目标 → 客户端 <span className="font-mono tabular-nums">{formatBytes(data.history.download_bytes)}</span>
                </span>
              </p>
            </>
          )}

          <Card className="mt-4">
            <CardHeader>
              {/* 原来这里右侧还挂着本周期 / 日均 / 两个方向，和上面的指标条是同三个数字 */}
              <CardTitle>每日流量趋势</CardTitle>
            </CardHeader>
            <CardContent className="h-72 pt-1">
              {hasTrend ? (
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={data.series} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
                    <defs>
                      <linearGradient id="usage-fill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="hsl(var(--primary))" stopOpacity={0.3} />
                        <stop offset="100%" stopColor="hsl(var(--primary))" stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                    <XAxis
                      dataKey="ts"
                      minTickGap={32}
                      tickFormatter={formatTrendDate}
                      tick={{ fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      tickFormatter={(value) => formatBytes(Number(value))}
                      tick={{ fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                      tickCount={4}
                      width={68}
                    />
                    <Tooltip
                      content={<UsageChartTooltip />}
                      cursor={{ stroke: "hsl(var(--primary))", strokeDasharray: "4 4", strokeOpacity: 0.45 }}
                    />
                    <Area
                      type="monotone"
                      name="当日用量"
                      dataKey="bytes"
                      stroke="hsl(var(--primary))"
                      fill="url(#usage-fill)"
                      strokeWidth={2}
                      activeDot={{
                        r: 4,
                        fill: "hsl(var(--primary))",
                        stroke: "hsl(var(--background))",
                        strokeWidth: 2,
                      }}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              ) : (
                <div className="flex h-full items-center justify-center">
                  <EmptyState icon={Activity} title="这个周期还没有流量" description="节点上报用量后，趋势会按天显示在这里。" />
                </div>
              )}
            </CardContent>
          </Card>

          <Card className="mt-4">
            <Tabs value={breakdown} onValueChange={selectBreakdown}>
              <CardHeader className="gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <CardTitle>流量明细</CardTitle>
                </div>
                <TabsList aria-label="流量统计方式">
                  <TabsTrigger value="forward">按转发</TabsTrigger>
                  <TabsTrigger value="line">按线路</TabsTrigger>
                  {isOwner ? <TabsTrigger value="node">按节点</TabsTrigger> : null}
                  {isOwner ? <TabsTrigger value="tenant">按租户</TabsTrigger> : null}
                </TabsList>
              </CardHeader>
              <TabsContent value={breakdown} className="mt-0">
                {selectedForwardID && breakdown === "forward" ? (
                  <div className="mx-4 mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-primary-line bg-primary-soft px-3 py-2 text-body">
                    <span>
                      正在查看转发 <span className="font-mono text-body-sm">{selectedForwardID}</span> 的统计
                    </span>
                    <Button variant="outline" size="sm" onClick={clearForwardFilter}>
                      查看全部转发
                    </Button>
                  </div>
                ) : null}
                {scopedBreakdownItems.length === 0 ? (
                  <div className="px-4 pb-4">
                    <EmptyState
                      icon={Activity}
                      title={selectedForwardID && breakdown === "forward" ? "所选转发在这个周期没有流量" : meta.emptyTitle}
                      description="节点上报数据后，会在这里显示对应的用量。"
                    />
                  </div>
                ) : (
                  <>
                    <Table className="responsive-card-table min-w-[680px]">
                      <TableHeader>
                        <TableRow>
                          <TableHead>{meta.title}</TableHead>
                          {breakdown === "forward" ? <TableHead>协议</TableHead> : null}
                      <TableHead className="text-right">客户端 → 目标</TableHead>
                      <TableHead className="text-right">目标 → 客户端</TableHead>
                      <TableHead className="text-right">合计</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {visibleBreakdown.map((item) => {
                          const identifier = breakdownIdentifier(breakdown, item);
                          return (
                            <TableRow key={`${breakdown}-${identifier || item.name}`}>
                              <TableCell data-label={meta.title} data-card-primary="true">
                                <div className="break-words font-medium">{item.name}</div>
                                {identifier ? <div className="break-all font-mono text-body-sm text-muted-foreground">{identifier}</div> : null}
                              </TableCell>
                              {breakdown === "forward" ? (
                                <TableCell data-label="协议">{"protocol" in item ? item.protocol : "—"}</TableCell>
                              ) : null}
                              <TableCell data-label="客户端 → 目标" className="text-right font-mono tabular-nums">{formatBytes(item.upload_bytes)}</TableCell>
                              <TableCell data-label="目标 → 客户端" className="text-right font-mono tabular-nums">{formatBytes(item.download_bytes)}</TableCell>
                              <TableCell data-label="合计" className="text-right font-mono font-medium tabular-nums">{formatBytes(item.bytes)}</TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                    <div className="border-t px-3">
                      <DataTablePagination
                        page={visibleBreakdownPage}
                        pageSize={breakdownPageSize}
                        total={scopedBreakdownItems.length}
                        onPageChange={setBreakdownPage}
                        pageSizeOptions={[10, 20, 50, 100]}
                        onPageSizeChange={(nextPageSize) => {
                          setBreakdownPageSize(nextPageSize);
                          setBreakdownPage(1);
                        }}
                      />
                    </div>
                  </>
                )}
              </TabsContent>
            </Tabs>
          </Card>
        </>
      ) : null}
    </PageBody>
  );
}

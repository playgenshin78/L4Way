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
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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

function breakdownMeta(view: BreakdownView) {
  switch (view) {
    case "line":
      return { title: "线路", description: "把同一条线路上的转发合并查看。", emptyTitle: "暂无线路流量" };
    case "node":
      return { title: "节点", description: "按实际接收流量的入口节点查看。", emptyTitle: "暂无节点流量" };
    case "tenant":
      return { title: "租户", description: "按租户账号汇总所选周期内的流量。", emptyTitle: "暂无租户流量" };
    default:
      return { title: "转发", description: "每条客户端访问地址对应的网络用量。", emptyTitle: "暂无转发流量" };
  }
}

function breakdownIdentifier(view: BreakdownView, item: BreakdownItem) {
  if (view === "forward" && "forward_id" in item) return item.forward_id;
  if (view === "line" && "line_id" in item) return item.line_id;
  if (view === "node" && "node_id" in item) return item.node_id;
  if (view === "tenant" && "tenant_id" in item) return item.tenant_id;
  return "";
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
        description={accountScope ? "当前账号的网络用量，包含 IP 头与重传流量" : "全平台网络用量，包含 IP 头与重传流量"}
        actions={
          <div className="flex gap-1" aria-label="统计时间范围">
            {([7, 30, 90] as RangeDays[]).map((value) => (
              <Button
                key={value}
                size="sm"
                variant={days === value ? "default" : "outline"}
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
      ) : usage.isError ? (
        <ErrorState error={usage.error} onRetry={() => usage.refetch()} />
      ) : data ? (
        <>
          <div className="grid gap-3 md:grid-cols-3">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-body">
                  {accountScope
                    ? data.quota.mode === "monthly" ? "本月流量额度" : data.quota.mode === "lifetime" ? "累计流量额度" : "账号历史累计"
                    : "全平台历史累计"}
                </CardTitle>
                <CardDescription>
                  {accountScope
                    ? data.quota.mode === "monthly" ? "按 UTC 自然月统计，到下月自动重新计算" : data.quota.mode === "lifetime" ? "当前账号全部转发的累计用量" : "当前账号全部转发的累计用量"
                    : "管理员和全部租户的累计用量"}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="text-metric tabular-nums">{formatBytes(accountScope ? data.quota.used_bytes : data.history.used_bytes)}</div>
                {accountScope && data.quota.quota_bytes ? (
                  <>
                    <Progress className="mt-3" value={quotaPercent} />
                    <p className="mt-2 text-body-sm text-muted-foreground">
                      配额 {formatBytes(data.quota.quota_bytes)} · {quotaPercent.toFixed(1)}%
                    </p>
                  </>
                ) : (
                  <p className="mt-2 text-body-sm text-muted-foreground">不受 7 / 30 / 90 天切换影响</p>
                )}
                <div className="mt-3 grid grid-cols-2 gap-2 border-t pt-3 text-body-sm">
                  <div><p className="text-muted-foreground">客户端 → 目标</p><p className="mt-1 font-mono tabular-nums">{formatBytes(accountScope ? data.quota.upload_bytes : data.history.upload_bytes)}</p></div>
                  <div><p className="text-muted-foreground">目标 → 客户端</p><p className="mt-1 font-mono tabular-nums">{formatBytes(accountScope ? data.quota.download_bytes : data.history.download_bytes)}</p></div>
                </div>
                <p className="mt-2 text-body-sm text-muted-foreground">{accountScope ? "流量额度按两个方向之和计算。" : "历史累计按两个方向之和计算。"}</p>
              </CardContent>
            </Card>
            {accountScope ? <>
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-body">带宽上限</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="text-metric tabular-nums">
                    {data.rate_limit_mbps === null ? "不限" : `${data.rate_limit_mbps} Mbps`}
                  </div>
                  <p className="mt-2 text-body-sm text-muted-foreground">账号可用的最高上下行带宽</p>
                </CardContent>
              </Card>
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-body">账号到期</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="text-metric">{data.expires_at ? formatDate(data.expires_at) : "长期有效"}</div>
                  <p className="mt-2 text-body-sm text-muted-foreground">到期后转发会自动暂停</p>
                </CardContent>
              </Card>
            </> : <>
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-body">所选周期用量</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="text-metric tabular-nums">{formatBytes(periodBytes)}</div>
                  <p className="mt-2 text-body-sm text-muted-foreground">最近 {days} 天的全平台流量</p>
                </CardContent>
              </Card>
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-body">日均用量</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="text-metric tabular-nums">{formatBytes(dailyAverage)}</div>
                  <p className="mt-2 text-body-sm text-muted-foreground">按最近 {days} 天计算</p>
                </CardContent>
              </Card>
            </>}
          </div>

          <Card className="mt-4">
            <CardHeader className="gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <CardTitle>每日流量趋势</CardTitle>
                <CardDescription className="mt-1">
                  最近 {days} 天内的每日网络用量；悬停图表可查看具体日期和流量。
                </CardDescription>
              </div>
              <dl className="grid shrink-0 grid-cols-3 gap-x-5 text-right text-body-sm">
                <div>
                  <dt className="text-muted-foreground">本周期</dt>
                  <dd className="mt-1 font-mono font-medium tabular-nums">{formatBytes(periodBytes)}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">日均</dt>
                  <dd className="mt-1 font-mono font-medium tabular-nums">{formatBytes(dailyAverage)}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">两个方向</dt>
                  <dd className="mt-1 font-mono font-medium tabular-nums">{formatBytes(periodUploadBytes)} / {formatBytes(periodDownloadBytes)}</dd>
                </div>
              </dl>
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
                  <CardDescription className="mt-1">{meta.description}</CardDescription>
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

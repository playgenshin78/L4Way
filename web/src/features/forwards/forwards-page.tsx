import { ArrowLeftRight, BarChart3, CheckCircle2, LoaderCircle, MoreHorizontal, Pause, Pencil, Play, Plus, Search, Trash2, XCircle } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { CopyButton } from "@/components/shared/copy-button";
import { DataTablePagination } from "@/components/shared/data-table-pagination";
import { EmptyState } from "@/components/shared/empty-state";
import { ErrorState } from "@/components/shared/error-state";
import { PageHeader } from "@/components/shared/page-header";
import { blockedReasonText, hasAllowedAction, isOperationTerminal, ResourceStateBadges, ResourceStatePanel } from "@/components/shared/resource-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useMe } from "@/features/auth/hooks";
import { useOperations } from "@/features/operations/hooks";
import { useAllTenants } from "@/features/tenants/hooks";
import { useLines } from "@/features/tunnels/hooks";
import { ApiError } from "@/lib/api/client";
import { getSummary, getUsage } from "@/lib/api/system";
import type { Forward, ForwardStatus, ForwardTCPCheck, Protocol } from "@/lib/api/types";
import { useDebouncedValue } from "@/lib/hooks/use-debounce";
import { formatBytes, formatDateTime } from "@/lib/utils";
import { DeleteForwardDialog } from "./delete-forward-dialog";
import { ForwardFormSheet } from "./forward-form-sheet";
import { useCheckForwardTCP, useForwards, useSetForwardEnabled } from "./hooks";

const DEFAULT_PAGE_SIZE = 10;
type UsageDays = 7 | 30 | 90;

function endpoint(value: { address: string; port: number }) { return `${value.address}:${value.port}`; }
function latencyLabel(milliseconds: number) { return milliseconds < 1 ? "<1 ms" : milliseconds < 10 ? `${milliseconds.toFixed(1)} ms` : `${Math.round(milliseconds)} ms`; }

function ForwardUsageSheet({ forward, open, onOpenChange, isOwner }: { forward: Forward | null; open: boolean; onOpenChange: (open: boolean) => void; isOwner: boolean }) {
  const [days, setDays] = useState<UsageDays>(30);
  const usage = useQuery({ queryKey: ["usage", "forward", forward?.id, days], queryFn: () => getUsage(days), enabled: open && Boolean(forward) });
  const item = usage.data?.by_forward.find((candidate) => candidate.forward_id === forward?.id);
  return <Sheet open={open} onOpenChange={onOpenChange}><SheetContent className="overflow-y-auto sm:max-w-lg"><SheetHeader><SheetTitle>转发详情与流量</SheetTitle><SheetDescription>访问入口、限制和双向流量都来自当前业务对象。</SheetDescription></SheetHeader>{forward ? <div className="mt-5 space-y-5"><ResourceStatePanel state={forward} showNodeStatus={isOwner} /><section className="surface-section"><dl className="grid gap-3 text-sm sm:grid-cols-2"><div><dt className="field-label">客户端访问地址</dt><dd className="technical-value mt-1 break-all">{endpoint(forward.access_endpoint)}</dd></div><div><dt className="field-label">目标地址</dt><dd className="technical-value mt-1 break-all">{endpoint(forward.target)}</dd></div><div><dt className="field-label">线路</dt><dd className="mt-1">{forward.line_name}</dd></div><div><dt className="field-label">协议</dt><dd className="mt-1">{forward.protocols.join(" / ").toUpperCase()}</dd></div><div><dt className="field-label">限速</dt><dd className="mt-1">{forward.rate_limit ? `${Math.round(forward.rate_limit / 1_000_000)} Mbps` : "不限"}</dd></div><div><dt className="field-label">累计上限</dt><dd className="mt-1">{forward.traffic_quota_bytes ? formatBytes(forward.traffic_quota_bytes) : "不限"}</dd></div><div><dt className="field-label">到期时间</dt><dd className="mt-1">{forward.expires_at ? formatDateTime(forward.expires_at) : "长期有效"}</dd></div>{isOwner ? <div><dt className="field-label">资源版本</dt><dd className="technical-value mt-1">{forward.resource_version}</dd></div> : null}</dl></section><section><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="section-title">流量统计</h3><div className="flex gap-1">{([7, 30, 90] as UsageDays[]).map((value) => <Button key={value} size="sm" variant={days === value ? "secondary" : "ghost"} onClick={() => setDays(value)}>{value} 天</Button>)}</div></div>{usage.isPending ? <div className="mt-3 grid gap-2 sm:grid-cols-3">{Array.from({ length: 3 }).map((_, index) => <Skeleton key={index} className="h-20" />)}</div> : usage.isError ? <div className="mt-3"><ErrorState error={usage.error} onRetry={() => usage.refetch()} /></div> : <div className="mt-3 grid gap-2 sm:grid-cols-3"><div className="metric-compact"><p>客户端 → 目标</p><strong>{formatBytes(item?.upload_bytes ?? 0)}</strong></div><div className="metric-compact"><p>目标 → 客户端</p><strong>{formatBytes(item?.download_bytes ?? 0)}</strong></div><div className="metric-compact"><p>合计</p><strong>{formatBytes(item?.bytes ?? 0)}</strong></div></div>}</section><Button asChild variant="outline" className="w-full"><Link to={`/usage?forward=${encodeURIComponent(forward.id)}`} onClick={() => onOpenChange(false)}>打开完整流量统计</Link></Button></div> : null}</SheetContent></Sheet>;
}

function TCPCheckButton({ forward, value, checking, onCheck }: { forward: Forward; value?: ForwardTCPCheck; checking: boolean; onCheck: () => void }) {
  return <Button type="button" variant="ghost" size="sm" className={value?.reachable ? "h-7 px-2 text-xs text-success" : value ? "h-7 px-2 text-xs text-destructive" : "h-7 px-2 text-xs"} disabled={checking} onClick={onCheck} title="由后端从实际执行位置检查目标 TCP 端口" aria-label={`检查转发 ${forward.id} 的目标 TCP 端口`}>{checking ? <><LoaderCircle className="animate-spin" aria-hidden />检查中</> : value?.reachable ? <><CheckCircle2 aria-hidden />{latencyLabel(value.latency_ms)}</> : value ? <><XCircle aria-hidden />不可达</> : "检查目标"}</Button>;
}

export function ForwardsPage() {
  const { data: me } = useMe();
  const isOwner = me?.account.role === "owner";
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<ForwardStatus | "">("");
  const [protocol, setProtocol] = useState<Protocol | "">("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const debouncedSearch = useDebouncedValue(search, 300);
  const query = useMemo(() => ({ page, page_size: pageSize, search: debouncedSearch, status, protocol }), [debouncedSearch, page, pageSize, protocol, status]);
  const list = useForwards(query);
  const summary = useQuery({ queryKey: ["summary"], queryFn: getSummary });
  const operations = useOperations();
  const tenants = useAllTenants(Boolean(isOwner));
  const lines = useLines(Boolean(me));
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Forward | null>(null);
  const [deleting, setDeleting] = useState<Forward | null>(null);
  const [changingState, setChangingState] = useState<Forward | null>(null);
  const [usageForward, setUsageForward] = useState<Forward | null>(null);
  const [checks, setChecks] = useState<Record<string, ForwardTCPCheck>>({});
  const setEnabled = useSetForwardEnabled();
  const checkTCP = useCheckForwardTCP();
  const items = list.data?.items ?? [];
  const hasFilter = Boolean(debouncedSearch || status || protocol);
  const canCreate = Boolean(summary.data && hasAllowedAction(summary.data.state, "create_forward"));
  const cleanupOperations = operations.data?.filter((operation) => operation.kind === "forward_cleanup") ?? [];
  const activeCleanup = cleanupOperations.filter((operation) => !isOperationTerminal(operation.operation_status));
  const cleanupAttention = cleanupOperations.filter((operation) => ["failed", "upgrade_required"].includes(operation.operation_status));

  function openCreate() { setEditing(null); setFormOpen(true); }
  function resetFilters() { setSearch(""); setStatus(""); setProtocol(""); setPage(1); }
  async function runCheck(forward: Forward) { try { const result = await checkTCP.mutateAsync(forward.id); setChecks((current) => ({ ...current, [forward.id]: result })); result.reachable ? toast.success(`目标可达，建连 ${latencyLabel(result.latency_ms)}`) : toast.error(result.message || "目标不可达"); } catch { /* mutation reports error */ } }

  return <div>
    <PageHeader title={isOwner ? "转发" : "我的转发"} description={isOwner ? "业务规则只包含线路、入口端口、协议与目标；节点拓扑由线路管理。" : "复制客户端访问地址，或创建和管理自己的业务转发。"} actions={<Button onClick={openCreate} disabled={!canCreate} title={!canCreate ? summary.data ? blockedReasonText(summary.data.state) : "正在读取平台状态" : undefined}><Plus aria-hidden />新建转发</Button>} />

    {activeCleanup.length || cleanupAttention.length ? <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning/30 bg-warning/5 p-4"><div><p className="text-sm font-semibold">{activeCleanup.length ? `${activeCleanup.length} 项删除清理进行中` : "当前没有正在执行的删除清理"}{cleanupAttention.length ? ` · ${cleanupAttention.length} 项需要处理` : ""}</p><p className="mt-1 text-xs leading-5 text-muted-foreground">转发退出活动列表后，清理进度、失败原因、升级要求和残留风险会保留在操作记录中。</p></div><Button asChild variant="outline" size="sm"><Link to="/operations">查看操作记录</Link></Button></div> : null}

    <Card>
      <div className="flex flex-col gap-2 border-b p-3 lg:flex-row lg:items-center"><div className="relative flex-1"><Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden /><Input value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} placeholder="搜索访问地址、目标、线路或编号…" className="pl-8" aria-label="搜索转发" /></div><div className="grid grid-cols-2 gap-2 sm:flex"><Select value={status || "all"} onValueChange={(value) => { setStatus(value === "all" ? "" : value as ForwardStatus); setPage(1); }}><SelectTrigger className="w-full sm:w-36" aria-label="按状态筛选"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">全部状态</SelectItem><SelectItem value="active">运行中</SelectItem><SelectItem value="paused">已暂停</SelectItem><SelectItem value="draining">平滑删除中</SelectItem></SelectContent></Select><Select value={protocol || "all"} onValueChange={(value) => { setProtocol(value === "all" ? "" : value as Protocol); setPage(1); }}><SelectTrigger className="w-full sm:w-28" aria-label="按协议筛选"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">全部协议</SelectItem><SelectItem value="tcp">TCP</SelectItem><SelectItem value="udp">UDP</SelectItem></SelectContent></Select></div></div>
      {list.isPending ? <div className="space-y-2 p-4">{Array.from({ length: 5 }).map((_, index) => <Skeleton key={index} className="h-14" />)}</div> : list.isError ? <div className="p-4"><ErrorState error={list.error} onRetry={() => list.refetch()} /></div> : !items.length ? <div className="p-4"><EmptyState icon={ArrowLeftRight} title={hasFilter ? "没有匹配的转发" : "还没有转发"} description={hasFilter ? "调整搜索或筛选条件。" : "选择一条可用线路并创建第一条业务规则。"} action={hasFilter ? <Button variant="outline" size="sm" onClick={resetFilters}>清除筛选</Button> : <Button size="sm" onClick={openCreate} disabled={!canCreate}><Plus aria-hidden />新建转发</Button>} /></div> : <>
        <Table className="responsive-card-table min-w-[980px] table-fixed"><TableHeader><TableRow><TableHead className="w-[21%]">客户端访问地址</TableHead><TableHead className="w-[20%]">目标地址</TableHead><TableHead className="w-[13%]">线路</TableHead><TableHead className="w-[12%]">协议</TableHead><TableHead className="w-[25%]">状态</TableHead><TableHead className="w-[9%]"><span className="sr-only">操作</span></TableHead></TableRow></TableHeader><TableBody>{items.map((forward) => {
          const canEdit = hasAllowedAction(forward, "edit") || hasAllowedAction(forward, "edit_port");
          const canPause = hasAllowedAction(forward, "pause");
          const canResume = hasAllowedAction(forward, "resume");
          const canDelete = hasAllowedAction(forward, "delete") || hasAllowedAction(forward, "force_delete");
          const reason = blockedReasonText(forward);
          const checking = checkTCP.isPending && checkTCP.variables === forward.id;
          return <TableRow key={forward.id}>
            <TableCell data-label="客户端访问地址" data-card-primary="true"><div className="flex min-w-0 items-center gap-2"><code className="technical-value min-w-0 flex-1 break-all font-medium">{endpoint(forward.access_endpoint)}</code><CopyButton text={endpoint(forward.access_endpoint)} label="复制" variant="ghost" className="shrink-0" /></div><div className="mt-1 flex min-w-0 items-center gap-2"><span className="technical-value truncate text-xs text-muted-foreground" title={forward.id}>{forward.id}</span>{isOwner ? <span className="truncate text-xs text-muted-foreground">· {forward.tenant_id === "owner" ? "管理员自用" : forward.tenant_name}</span> : null}</div></TableCell>
            <TableCell data-label="目标地址"><div className="flex flex-wrap items-center gap-1"><span className="technical-value break-all text-xs">{endpoint(forward.target)}</span>{forward.protocols.includes("tcp") ? <TCPCheckButton forward={forward} value={checks[forward.id]} checking={checking} onCheck={() => void runCheck(forward)} /> : null}</div></TableCell>
            <TableCell data-label="线路">{isOwner ? <Link className="text-sm font-medium text-primary hover:underline" to={`/lines?line=${encodeURIComponent(forward.line_id)}`}>{forward.line_name}</Link> : <span className="text-sm">{forward.line_name}</span>}</TableCell>
            <TableCell data-label="协议"><span className="flex flex-wrap gap-1">{forward.protocols.map((item) => <Badge key={item} variant="outline" className="font-mono uppercase">{item}</Badge>)}</span></TableCell>
            <TableCell data-label="状态"><ResourceStateBadges state={forward} showNodeStatus={Boolean(isOwner)} /></TableCell>
            <TableCell data-card-actions="true"><div className="flex items-center justify-end gap-1"><Button variant="ghost" size="icon" aria-label={`查看转发 ${forward.id} 流量`} title="查看详情与流量" onClick={() => setUsageForward(forward)}><BarChart3 aria-hidden /></Button><DropdownMenu><DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label={`管理转发 ${forward.id}`}><MoreHorizontal aria-hidden /></Button></DropdownMenuTrigger><DropdownMenuContent align="end"><DropdownMenuItem disabled={!canEdit} title={!canEdit ? reason : undefined} onClick={() => { setEditing(forward); setFormOpen(true); }}><Pencil aria-hidden />编辑转发{hasAllowedAction(forward, "edit_port") ? " / 入口端口" : ""}</DropdownMenuItem>{canPause ? <DropdownMenuItem onClick={() => setChangingState(forward)}><Pause aria-hidden />暂停转发</DropdownMenuItem> : null}{canResume ? <DropdownMenuItem onClick={() => setChangingState(forward)}><Play aria-hidden />恢复转发</DropdownMenuItem> : null}<DropdownMenuSeparator /><DropdownMenuItem className="text-destructive focus:text-destructive" disabled={!canDelete} title={!canDelete ? reason : undefined} onClick={() => setDeleting(forward)}><Trash2 aria-hidden />{forward.lifecycle === "draining" ? "立即结束并清理" : "删除转发"}</DropdownMenuItem></DropdownMenuContent></DropdownMenu></div></TableCell>
          </TableRow>;
        })}</TableBody></Table>
        <div className="border-t px-3"><DataTablePagination page={list.data.page} pageSize={list.data.page_size} total={list.data.total} onPageChange={setPage} pageSizeOptions={[10, 20, 50]} onPageSizeChange={(next) => { setPageSize(next); setPage(1); }} /></div>
      </>}
    </Card>

    <ForwardFormSheet open={formOpen} onOpenChange={setFormOpen} forward={editing} tenants={tenants.data ?? []} lines={lines.data ?? []} isOwner={Boolean(isOwner)} />
    <DeleteForwardDialog forward={deleting} open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)} onOperation={(operationId) => navigate(`/operations?operation=${encodeURIComponent(operationId)}`)} />
    <ConfirmDialog open={changingState !== null} onOpenChange={(open) => !open && setChangingState(null)} title={changingState?.lifecycle === "active" ? "暂停这条转发？" : "恢复这条转发？"} description={changingState?.lifecycle === "active" ? "请求提交后会停止新连接；是否应用完成以配置确认状态为准。" : "请求提交后会重新允许新连接；页面会等待配置确认，不会把 API 成功当作已生效。"} confirmLabel={changingState?.lifecycle === "active" ? "提交暂停请求" : "提交恢复请求"} loading={setEnabled.isPending} onConfirm={async () => { if (!changingState) return; try { await setEnabled.mutateAsync({ id: changingState.id, enabled: changingState.lifecycle !== "active", resourceVersion: changingState.resource_version }); setChangingState(null); } catch (error) { if (error instanceof ApiError) toast.error(error.message); } }} />
    <ForwardUsageSheet forward={usageForward} open={usageForward !== null} onOpenChange={(open) => !open && setUsageForward(null)} isOwner={Boolean(isOwner)} />
  </div>;
}

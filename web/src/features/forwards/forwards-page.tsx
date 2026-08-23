import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeftRight,
  CheckCircle2,
  Copy,
  LoaderCircle,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  Plus,
  Search,
  Trash2,
  XCircle,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { DataTablePagination } from "@/components/shared/data-table-pagination";
import { EmptyState } from "@/components/shared/empty-state";
import { ErrorState } from "@/components/shared/error-state";
import { PageHeader } from "@/components/shared/page-header";
import { ForwardStatusBadge } from "@/components/shared/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useMe } from "@/features/auth/hooks";
import { useAllTenants } from "@/features/tenants/hooks";
import { useLines } from "@/features/tunnels/hooks";
import { ApiError } from "@/lib/api/client";
import { getUsage } from "@/lib/api/system";
import type { Forward, ForwardStatus, ForwardTCPCheck, Protocol } from "@/lib/api/types";
import { useDebouncedValue } from "@/lib/hooks/use-debounce";
import { useOnline } from "@/lib/hooks/use-online";
import { formatBytes } from "@/lib/utils";
import { DeleteForwardDialog } from "./delete-forward-dialog";
import { ForwardFormSheet } from "./forward-form-sheet";
import { useCheckForwardTCP, useForwards, useSetForwardEnabled } from "./hooks";

const DEFAULT_PAGE_SIZE = 10;
type UsageDays = 7 | 30 | 90;

function formatTCPingLatency(milliseconds: number) {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return "—";
  if (milliseconds < 1) return "<1 ms";
  if (milliseconds < 10) return `${milliseconds.toFixed(1)} ms`;
  return `${Math.round(milliseconds)} ms`;
}

function TCPCheckButton({
  forward,
  value,
  checking,
  disabled,
  onCheck,
}: {
  forward: Forward;
  value?: ForwardTCPCheck;
  checking: boolean;
  disabled: boolean;
  onCheck: () => void;
}) {
  const content = checking ? (
    <>
      <LoaderCircle className="size-3 animate-spin" aria-hidden />
      检查中
    </>
  ) : value?.reachable ? (
    <>
      <CheckCircle2 className="size-3.5" aria-hidden />
      {formatTCPingLatency(value.latency_ms)}
    </>
  ) : value ? (
    <>
      <XCircle className="size-3.5" aria-hidden />
      不可达
    </>
  ) : (
    "检查目标"
  );

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className={value?.reachable ? "h-7 shrink-0 gap-1 px-2 text-xs text-success" : value ? "h-7 shrink-0 gap-1 px-2 text-xs text-destructive" : "h-7 shrink-0 px-2 text-xs"}
      disabled={disabled}
      onClick={onCheck}
      title="检查目标 TCP 端口是否可连接"
      aria-label={`检查转发 ${forward.id} 的目标 TCP 端口`}
    >
      {content}
    </Button>
  );
}

function ForwardUsageSheet({
  forward,
  open,
  onOpenChange,
}: {
  forward: Forward | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [days, setDays] = useState<UsageDays>(30);
  const usage = useQuery({
    queryKey: ["usage", "forward", forward?.id, days],
    queryFn: () => getUsage(days),
    enabled: open && forward !== null,
  });
  const item = usage.data?.by_forward.find((candidate) => candidate.forward_id === forward?.id);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex h-full flex-col">
        <SheetHeader>
          <SheetTitle>转发流量</SheetTitle>
          <SheetDescription>查看这条转发在所选周期内的网络用量。</SheetDescription>
        </SheetHeader>
        {forward ? (
          <div className="mt-2 space-y-5 overflow-y-auto pr-1">
            <dl className="space-y-3 rounded-lg border bg-muted/20 p-4 text-sm">
              <div>
                <dt className="text-xs text-muted-foreground">连接地址</dt>
                <dd className="mt-1 font-mono text-xs">{forward.listen.address}:{forward.listen.port}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">线路</dt>
                <dd className="mt-1 font-medium">{forward.line_name}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">目标</dt>
                <dd className="mt-1 font-mono text-xs">{forward.target.address}:{forward.target.port}</dd>
              </div>
            </dl>
            <div>
              <p className="text-sm font-medium">统计周期</p>
              <div className="mt-2 flex gap-2">
                {([7, 30, 90] as UsageDays[]).map((value) => (
                  <Button key={value} size="sm" variant={days === value ? "default" : "outline"} onClick={() => setDays(value)}>
                    {value} 天
                  </Button>
                ))}
              </div>
            </div>
            <div className="rounded-lg border p-4">
              <p className="text-xs text-muted-foreground">最近 {days} 天用量</p>
              {usage.isPending ? <Skeleton className="mt-2 h-8 w-28" /> : <p className="mt-1 text-2xl font-semibold tabular-nums">{formatBytes(item?.bytes ?? 0)}</p>}
              <p className="mt-2 text-xs leading-5 text-muted-foreground">统计包含 IP 头和重传流量；不会主动测速或检查连接。</p>
            </div>
            <Button asChild variant="outline" className="w-full">
              <Link to={`/usage?forward=${encodeURIComponent(forward.id)}`} onClick={() => onOpenChange(false)}>
                查看完整统计
              </Link>
            </Button>
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

export function ForwardsPage() {
  const { data: me } = useMe();
  const account = me?.account;
  const isOwner = account?.role === "owner";
  const online = useOnline();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<ForwardStatus | "">("");
  const [protocol, setProtocol] = useState<Protocol | "">("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const debouncedSearch = useDebouncedValue(search, 300);
  const query = useMemo(
    () => ({ page, page_size: pageSize, search: debouncedSearch, status, protocol }),
    [page, pageSize, debouncedSearch, status, protocol],
  );
  const list = useForwards(query);
  const tenants = useAllTenants(Boolean(isOwner));
  const lines = useLines(Boolean(account));
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<Forward | null>(null);
  const [deleting, setDeleting] = useState<Forward | null>(null);
  const [pausing, setPausing] = useState<Forward | null>(null);
  const [usageForward, setUsageForward] = useState<Forward | null>(null);
  const [tcpChecks, setTCPChecks] = useState<Record<string, ForwardTCPCheck>>({});
  const setEnabled = useSetForwardEnabled();
  const checkTCP = useCheckForwardTCP();

  const items = list.data?.items ?? [];
  const clusterPlanMissing = list.error instanceof ApiError && list.error.code === "cluster_plan_not_configured";
  const hasFilter = Boolean(debouncedSearch || status || protocol);

  async function runTCPCheck(forward: Forward) {
    try {
      const result = await checkTCP.mutateAsync(forward.id);
      setTCPChecks((current) => ({ ...current, [forward.id]: result }));
      if (result.reachable) toast.success(`目标 TCP 端口可连接，建连 ${formatTCPingLatency(result.latency_ms)}`);
      else toast.error(result.message || "目标 TCP 端口不可连接");
    } catch {
      // The mutation reports a user-facing API error.
    }
  }

  function openCreate() {
    setEditing(null);
    setSheetOpen(true);
  }

  function openEdit(forward: Forward) {
    setEditing(forward);
    setSheetOpen(true);
  }

  function resetFilters() {
    setSearch("");
    setStatus("");
    setProtocol("");
    setPage(1);
  }

  function copyConnection(forward: Forward) {
    void navigator.clipboard
      ?.writeText(`${forward.listen.address}:${forward.listen.port}`)
      .then(() => toast.success("连接地址已复制"))
      .catch(() => toast.error("复制失败"));
  }

  return (
    <div>
      <PageHeader
        title={isOwner ? "转发" : "我的转发"}
        description={isOwner ? "通过线路统一创建和管理 TCP / UDP 转发。" : "选择线路、协议和目标即可创建转发。"}
        actions={
          <Button onClick={openCreate} disabled={!online || clusterPlanMissing}>
            <Plus aria-hidden />
            新建转发
          </Button>
        }
      />
      {clusterPlanMissing ? (
        <Card className="border-warning/40 bg-warning/5 p-6">
          <h3 className="text-sm font-semibold">还不能创建转发</h3>
          <p className="mt-1 text-sm leading-6 text-muted-foreground">请先让至少一个节点完成接入，再由管理员创建线路。</p>
        </Card>
      ) : (
        <Card>
          <div className="flex flex-col gap-2 border-b p-3 sm:flex-row sm:items-center">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setPage(1);
                }}
                placeholder="搜索编号、连接地址或目标…"
                className="pl-8"
                aria-label="搜索转发"
              />
            </div>
            <div className="flex gap-2">
              <Select
                value={status || "all"}
                onValueChange={(value) => {
                  setStatus(value === "all" ? "" : (value as ForwardStatus));
                  setPage(1);
                }}
              >
                <SelectTrigger className="w-32" aria-label="按状态筛选">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部状态</SelectItem>
                  <SelectItem value="active">运行中</SelectItem>
                  <SelectItem value="paused">已暂停</SelectItem>
                  <SelectItem value="draining">平滑删除中</SelectItem>
                  <SelectItem value="force_deleting">立即删除中</SelectItem>
                </SelectContent>
              </Select>
              <Select
                value={protocol || "all"}
                onValueChange={(value) => {
                  setProtocol(value === "all" ? "" : (value as Protocol));
                  setPage(1);
                }}
              >
                <SelectTrigger className="w-28" aria-label="按协议筛选">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部协议</SelectItem>
                  <SelectItem value="tcp">TCP</SelectItem>
                  <SelectItem value="udp">UDP</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          {list.isPending ? (
            <div className="space-y-2 p-4" aria-busy="true" aria-label="加载中">
              {Array.from({ length: 5 }).map((_, index) => <Skeleton key={index} className="h-10 w-full" />)}
            </div>
          ) : list.isError ? (
            <div className="p-4">
              <ErrorState error={list.error} onRetry={() => list.refetch()} />
            </div>
          ) : items.length === 0 ? (
            <div className="p-4">
              <EmptyState
                icon={ArrowLeftRight}
                title={hasFilter ? "没有匹配的转发" : "还没有转发"}
                description={hasFilter ? "尝试调整搜索或筛选条件。" : isOwner ? "先创建线路，再创建第一条转发。" : "等待管理员给你分配线路，或创建第一条转发。"}
                action={
                  hasFilter ? (
                    <Button variant="outline" size="sm" onClick={resetFilters}>清除筛选</Button>
                  ) : (
                    <Button size="sm" onClick={openCreate} disabled={!online}>
                      <Plus aria-hidden />
                      新建转发
                    </Button>
                  )
                }
              />
            </div>
          ) : (
            <>
              <div>
                <Table className="responsive-card-table min-w-[900px] table-fixed">
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-[22%]">编号</TableHead>
                      <TableHead className="w-[11%]">线路</TableHead>
                      <TableHead className="w-[15%]">连接地址</TableHead>
                      <TableHead className="w-[20%]">目标地址</TableHead>
                      <TableHead className="w-[9%]">协议</TableHead>
                      <TableHead className="w-[9%]">状态</TableHead>
                      <TableHead className="w-[8%]">流量</TableHead>
                      <TableHead className="w-[5%]"><span className="sr-only">操作</span></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((forward) => {
                      const busy = forward.status === "draining" || forward.status === "force_deleting";
                      const tcpCheck = tcpChecks[forward.id];
                      const checking = checkTCP.isPending && checkTCP.variables === forward.id;
                      return (
                        <TableRow key={forward.id}>
                          <TableCell data-label="编号" data-card-primary="true">
                            <div className="break-all font-mono text-[13px] font-medium md:truncate" title={forward.id}>{forward.id}</div>
                            {isOwner ? <div className="text-xs text-muted-foreground">{forward.tenant_id === "owner" ? "管理员自用" : forward.tenant_name}</div> : null}
                          </TableCell>
                          <TableCell data-label="线路" className="break-words text-sm">{forward.line_name}</TableCell>
                          <TableCell data-label="连接地址" className="font-mono text-xs">
                            <span className="block truncate" title={`${forward.listen.address}:${forward.listen.port}`}>
                              {forward.listen.address}:{forward.listen.port}
                            </span>
                          </TableCell>
                          <TableCell data-label="目标地址">
                            <div className="flex flex-wrap items-center justify-end gap-2 md:flex-nowrap md:justify-start">
                              <span className="min-w-0 break-all font-mono text-xs md:truncate">{forward.target.address}:{forward.target.port}</span>
                              {forward.protocols.includes("tcp") ? (
                                <TCPCheckButton
                                  forward={forward}
                                  value={tcpCheck}
                                  checking={checking}
                                  disabled={!online || checking}
                                  onCheck={() => void runTCPCheck(forward)}
                                />
                              ) : null}
                            </div>
                          </TableCell>
                          <TableCell data-label="协议">
                            <span className="flex justify-end gap-1 md:justify-start">
                              {forward.protocols.map((item) => <Badge key={item} variant="outline" className="font-mono uppercase">{item}</Badge>)}
                            </span>
                          </TableCell>
                          <TableCell data-label="状态"><ForwardStatusBadge status={forward.status} /></TableCell>
                          <TableCell data-label="流量">
                            <Button variant="outline" size="sm" className="h-7 px-2 text-xs" onClick={() => setUsageForward(forward)}>
                              查看统计
                            </Button>
                          </TableCell>
                          <TableCell data-label="操作" data-card-actions="true">
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button variant="ghost" size="icon" aria-label={`转发 ${forward.id} 的操作`}>
                                  <MoreHorizontal aria-hidden />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                <DropdownMenuItem onClick={() => openEdit(forward)} disabled={!online || !forward.editable || busy}>
                                  <Pencil aria-hidden />
                                  编辑
                                </DropdownMenuItem>
                                <DropdownMenuItem onClick={() => copyConnection(forward)}>
                                  <Copy aria-hidden />
                                  复制连接地址
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                {forward.status === "active" ? (
                                  <DropdownMenuItem onClick={() => setPausing(forward)} disabled={!online}>
                                    <Pause aria-hidden />
                                    暂停
                                  </DropdownMenuItem>
                                ) : forward.status === "paused" ? (
                                  <DropdownMenuItem
                                    onClick={() => setEnabled.mutate({ id: forward.id, enabled: true, resourceVersion: forward.resource_version })}
                                    disabled={!online || setEnabled.isPending}
                                  >
                                    <Play aria-hidden />
                                    恢复
                                  </DropdownMenuItem>
                                ) : null}
                                <DropdownMenuItem
                                  className="text-destructive focus:text-destructive"
                                  onClick={() => setDeleting(forward)}
                                  disabled={!online || forward.status === "force_deleting"}
                                >
                                  <Trash2 aria-hidden />
                                  删除…
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
              <div className="border-t px-3">
                <DataTablePagination
                  page={list.data.page}
                  pageSize={list.data.page_size}
                  total={list.data.total}
                  onPageChange={setPage}
                  pageSizeOptions={[10, 20, 50, 100]}
                  onPageSizeChange={(nextPageSize) => {
                    setPageSize(nextPageSize);
                    setPage(1);
                  }}
                />
              </div>
            </>
          )}
        </Card>
      )}
      <ForwardFormSheet
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        forward={editing}
        tenants={tenants.data ?? []}
        lines={lines.data ?? []}
        isOwner={Boolean(isOwner)}
      />
      <ForwardUsageSheet forward={usageForward} open={usageForward !== null} onOpenChange={(open) => !open && setUsageForward(null)} />
      <DeleteForwardDialog forward={deleting} open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)} />
      <ConfirmDialog
        open={pausing !== null}
        onOpenChange={(open) => !open && setPausing(null)}
        title={`暂停转发 ${pausing?.id}？`}
        description="暂停后，新连接会立即被拒绝；恢复后会自动重新启用。"
        confirmLabel="暂停转发"
        loading={setEnabled.isPending}
        onConfirm={async () => {
          if (!pausing) return;
          try {
            await setEnabled.mutateAsync({ id: pausing.id, enabled: false, resourceVersion: pausing.resource_version });
            setPausing(null);
          } catch {
            // The mutation reports a user-facing API error.
          }
        }}
      />
    </div>
  );
}

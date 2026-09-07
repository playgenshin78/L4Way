import { ArrowLeftRight, BarChart3, CheckCircle2, LoaderCircle, MoreHorizontal, Pause, Pencil, Play, Plus, Radar, Search, Trash2, XCircle } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { toast } from "sonner";

import { ActionGuard, GuardedMenuItemLabel, actionState } from "@/components/shared/action-guard";
import { Callout } from "@/components/shared/callout";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { CopyEndpoint } from "@/components/shared/copy-text";
import { DataTable } from "@/components/shared/data-table";
import { DataTablePagination } from "@/components/shared/data-table-pagination";
import { DescriptionItem, DescriptionList } from "@/components/shared/description-list";
import { ErrorState } from "@/components/shared/error-state";
import { PageBody, Section } from "@/components/shared/layout";
import { PageHeader } from "@/components/shared/page-header";
import { QueryFeedback } from "@/components/shared/query-feedback";
import { ResourceStatePanel, StatusDotSummary, StatusSummary, isOperationTerminal } from "@/components/shared/resource-state";
import { Stat } from "@/components/shared/stat";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useMe } from "@/features/auth/hooks";
import { useOperations } from "@/features/operations/hooks";
import { useAllTenants } from "@/features/tenants/hooks";
import { useLines } from "@/features/tunnels/hooks";
import { ApiError } from "@/lib/api/client";
import { getSummary, getUsage } from "@/lib/api/system";
import type { Forward, ForwardStatus, ForwardTCPCheck, ForwardTenantScope, Protocol } from "@/lib/api/types";
import { useDebouncedValue } from "@/lib/hooks/use-debounce";
import { cn, formatBytes, formatDateTime } from "@/lib/utils";
import { DeleteForwardDialog } from "./delete-forward-dialog";
import { ForwardFormSheet } from "./forward-form-sheet";
import { useCheckForwardTCP, useForward, useForwards, useSetForwardEnabled } from "./hooks";

const DEFAULT_PAGE_SIZE = 10;
type UsageDays = 7 | 30 | 90;

function endpoint(value: { address: string; port: number }) {
  return `${value.address}:${value.port}`;
}

function latencyLabel(milliseconds: number) {
  return milliseconds < 1 ? "<1 ms" : milliseconds < 10 ? `${milliseconds.toFixed(1)} ms` : `${Math.round(milliseconds)} ms`;
}

function ForwardUsageSheet({
  forwardId,
  open,
  onOpenChange,
  isOwner,
}: {
  forwardId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  isOwner: boolean;
}) {
  const [days, setDays] = useState<UsageDays>(30);
  const detail = useForward(open ? forwardId : null);
  const forward = detail.data;
  const usage = useQuery({
    queryKey: ["usage", "forward", forward?.id, days],
    queryFn: () => getUsage(days),
    enabled: open && Boolean(forward),
  });
  const item = usage.data?.by_forward.find((candidate) => candidate.forward_id === forward?.id);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="overflow-y-auto sm:max-w-lg" aria-describedby={undefined}>
        <SheetHeader>
          <SheetTitle>转发详情与流量</SheetTitle>
        </SheetHeader>

        {detail.isPending ? <Skeleton className="mt-section h-64" /> : detail.isError && !forward ? (
          <div className="mt-section"><ErrorState error={detail.error} onRetry={() => detail.refetch()} /></div>
        ) : forward ? (
          <PageBody className="mt-section">
            <QueryFeedback query={detail} />
            <ResourceStatePanel state={forward} showNodeStatus={isOwner} />

            <section className="surface-section">
              <DescriptionList>
                <DescriptionItem term="客户端访问地址" mono>{endpoint(forward.access_endpoint)}</DescriptionItem>
                <DescriptionItem term="目标地址" mono>{endpoint(forward.target)}</DescriptionItem>
                <DescriptionItem term="线路">{forward.line_name}</DescriptionItem>
                <DescriptionItem term="协议">{forward.protocols.join(" / ").toUpperCase()}</DescriptionItem>
                <DescriptionItem term="限速">{forward.rate_limit ? `${Math.round(forward.rate_limit / 1_000_000)} Mbps` : "不限"}</DescriptionItem>
                <DescriptionItem term="累计上限">{forward.traffic_quota_bytes ? formatBytes(forward.traffic_quota_bytes) : "不限"}</DescriptionItem>
                <DescriptionItem term="到期时间">{forward.expires_at ? formatDateTime(forward.expires_at) : "长期有效"}</DescriptionItem>
              </DescriptionList>
            </section>

            <Section
              title="流量统计"
              headingLevel="h3"
              actions={
                <div className="flex gap-1">
                  {([7, 30, 90] as UsageDays[]).map((value) => (
                    <Button key={value} size="sm" variant={days === value ? "secondary" : "ghost"} onClick={() => setDays(value)}>
                      {value} 天
                    </Button>
                  ))}
                </div>
              }
            >
              {usage.isPending ? (
                <div className="grid gap-inline sm:grid-cols-3">
                  {Array.from({ length: 3 }).map((_, index) => (
                    <Skeleton key={index} className="h-[4.5rem]" />
                  ))}
                </div>
              ) : usage.isError ? (
                <ErrorState error={usage.error} onRetry={() => usage.refetch()} />
              ) : (
                <div className="grid gap-inline sm:grid-cols-3">
                  <Stat size="sm" label="客户端 → 目标" value={formatBytes(item?.upload_bytes ?? 0)} />
                  <Stat size="sm" label="目标 → 客户端" value={formatBytes(item?.download_bytes ?? 0)} />
                  <Stat size="sm" label="合计" value={formatBytes(item?.bytes ?? 0)} />
                </div>
              )}
            </Section>

            <Button asChild variant="outline" className="w-full">
              <Link to={`/usage?forward=${encodeURIComponent(forward.id)}`} onClick={() => onOpenChange(false)}>
                打开完整流量统计
              </Link>
            </Button>
          </PageBody>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

/** 检查结果：只在用户主动查过之后出现，默认不占位 */
function TCPCheckResult({ value }: { value: ForwardTCPCheck }) {
  return value.reachable ? (
    <span className="inline-flex shrink-0 items-center gap-1 text-body-sm text-ok-ink">
      <CheckCircle2 className="size-3.5" aria-hidden />
      {latencyLabel(value.latency_ms)}
    </span>
  ) : (
    <span className="inline-flex shrink-0 items-center gap-1 text-body-sm text-danger-ink">
      <XCircle className="size-3.5" aria-hidden />
      不可达
    </span>
  );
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
  /*
   * 管理员自己也要建转发，而它们和租户的混在同一张表里既数不清也筛不出来。
   * 租户视角本来就只看得到自己的，这个维度对他们不存在，所以不出现这一栏。
   */
  const [scope, setScope] = useState<ForwardTenantScope>("");
  const debouncedSearch = useDebouncedValue(search, 300);
  const query = useMemo(
    () => ({ page, page_size: pageSize, search: debouncedSearch, status, protocol, tenant_scope: isOwner ? scope : "" }),
    [debouncedSearch, isOwner, page, pageSize, protocol, scope, status],
  );
  const list = useForwards(query);
  const summary = useQuery({ queryKey: ["summary"], queryFn: getSummary });
  const operations = useOperations();
  const tenants = useAllTenants(Boolean(isOwner));
  const lines = useLines(Boolean(me));
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Forward | null>(null);
  const [deleting, setDeleting] = useState<Forward | null>(null);
  const [changingState, setChangingState] = useState<Forward | null>(null);
  const [usageForwardId, setUsageForwardId] = useState<string | null>(null);
  const [checks, setChecks] = useState<Record<string, ForwardTCPCheck & { configuration: string }>>({});
  const setEnabled = useSetForwardEnabled();
  const checkTCP = useCheckForwardTCP();

  const items = list.data?.items ?? [];
  const hasFilter = Boolean(debouncedSearch || status || protocol);
  /* 「管理员」栏里每行都是"管理员自用"，那一列写四个一样的字没有信息量 */
  const showTenant = Boolean(isOwner) && scope !== "owner";
  const scopeTabs: Array<{ value: ForwardTenantScope; label: string }> = [
    { value: "", label: "全部" },
    { value: "tenants", label: "租户" },
    { value: "owner", label: "管理员" },
  ];
  const cleanupOperations = operations.data?.filter((operation) => operation.kind === "forward_cleanup") ?? [];
  const activeCleanup = cleanupOperations.filter((operation) => !isOperationTerminal(operation.operation_status));
  const cleanupAttention = cleanupOperations.filter((operation) => ["failed", "upgrade_required"].includes(operation.operation_status));

  function openCreate() {
    setEditing(null);
    setFormOpen(true);
  }

  function resetFilters() {
    setSearch("");
    setStatus("");
    setProtocol("");
    setPage(1);
  }

  /* 换栏等于换了一份列表，页码必须回到第一页，否则会停在一个不存在的页上 */
  function changeScope(next: ForwardTenantScope) {
    setScope(next);
    setPage(1);
  }

  async function runCheck(forward: Forward) {
    try {
      const result = await checkTCP.mutateAsync(forward.id);
      setChecks((current) => ({ ...current, [forward.id]: { ...result, configuration: checkConfiguration(forward) } }));
      if (result.reachable) toast.success(`目标可达，建连 ${latencyLabel(result.latency_ms)}`);
      else toast.error(result.message || "目标不可达");
    } catch {
      /* mutation reports error */
    }
  }

  const createButton = (
    <ActionGuard resource={summary.data?.state} action="create_forward" loadingReason="正在读取平台状态，稍后即可创建。">
      <Button onClick={openCreate}>
        <Plus aria-hidden />
        新建转发
      </Button>
    </ActionGuard>
  );

  return (
    <PageBody>
      <PageHeader
        title={isOwner ? "转发" : "我的转发"}
        actions={createButton}
      />

      {isOwner ? (
        <Tabs value={scope} onValueChange={(value) => changeScope(value as ForwardTenantScope)}>
          <TabsList>
            {scopeTabs.map((tab) => (
              <TabsTrigger key={tab.value || "all"} value={tab.value}>
                {tab.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      ) : null}

      {/* 只留一句话：多一行说明会把提示条撑高，也会把右边的按钮挤歪 */}
      {activeCleanup.length || cleanupAttention.length ? (
        <Callout
          tone={cleanupAttention.length ? "warn" : "info"}
          title={`${activeCleanup.length ? `${activeCleanup.length} 项删除正在后台完成` : "删除任务已全部完成"}${
            cleanupAttention.length ? ` · ${cleanupAttention.length} 项需要处理` : ""
          }`}
          action={
            <Button asChild variant="outline" size="sm">
              <Link to="/operations">查看操作记录</Link>
            </Button>
          }
        />
      ) : null}

      <DataTable
        query={list}
        isEmpty={items.length === 0}
        empty={{
          icon: ArrowLeftRight,
          title: hasFilter ? "没有匹配的转发" : scope === "owner" ? "还没有管理员自用的转发" : scope === "tenants" ? "租户还没有转发" : "还没有转发",
          description: hasFilter ? "调整搜索或筛选条件。" : "选择一条可用线路并创建第一条业务规则。",
          action: hasFilter ? (
            <Button variant="outline" size="sm" onClick={resetFilters}>
              清除筛选
            </Button>
          ) : (
            <ActionGuard resource={summary.data?.state} action="create_forward" loadingReason="正在读取平台状态，稍后即可创建。">
              <Button size="sm" onClick={openCreate}>
                <Plus aria-hidden />
                新建转发
              </Button>
            </ActionGuard>
          ),
        }}
        toolbar={
          <>
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setPage(1);
                }}
                placeholder="搜索访问地址、目标、线路或编号…"
                className="pl-8"
                aria-label="搜索转发"
              />
            </div>
            <div className="grid grid-cols-2 gap-inline sm:flex">
              <Select
                value={status || "all"}
                onValueChange={(value) => {
                  setStatus(value === "all" ? "" : (value as ForwardStatus));
                  setPage(1);
                }}
              >
                <SelectTrigger className="w-full sm:w-36" aria-label="按状态筛选">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部状态</SelectItem>
                  <SelectItem value="active">设为启用</SelectItem>
                  <SelectItem value="paused">已暂停</SelectItem>
                  <SelectItem value="draining">平滑删除中</SelectItem>
                </SelectContent>
              </Select>
              <Select
                value={protocol || "all"}
                onValueChange={(value) => {
                  setProtocol(value === "all" ? "" : (value as Protocol));
                  setPage(1);
                }}
              >
                <SelectTrigger className="w-full sm:w-28" aria-label="按协议筛选">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部协议</SelectItem>
                  <SelectItem value="tcp">TCP</SelectItem>
                  <SelectItem value="udp">UDP</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </>
        }
        pagination={
          list.data ? (
            <DataTablePagination
              page={list.data.page}
              pageSize={list.data.page_size}
              total={list.data.total}
              onPageChange={setPage}
              pageSizeOptions={[10, 20, 50]}
              onPageSizeChange={(next) => {
                setPageSize(next);
                setPage(1);
              }}
            />
          ) : null
        }
      >
        {/* 少一列就少要一截宽度，否则「管理员」栏下会凭空多出一条横向滚动条 */}
        <Table className={cn("responsive-card-table table-fixed", showTenant ? "min-w-[62rem]" : "min-w-[54rem]")}>
          <TableHeader>
            <TableRow>
              <TableHead className="w-[3%]"><span className="sr-only">状态概览</span></TableHead>
              <TableHead className="w-[21%]">客户端访问地址</TableHead>
              <TableHead className="w-[18%]">目标地址</TableHead>
              <TableHead className="w-[14%]">线路</TableHead>
              {showTenant ? <TableHead className="w-[12%]">租户</TableHead> : null}
              <TableHead className="w-[12%]">协议</TableHead>
              <TableHead className={showTenant ? "w-[15%]" : "w-[27%]"}>状态</TableHead>
              <TableHead className="w-20">
                <span className="sr-only">操作</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((forward) => (
              <ForwardRow
                key={forward.id}
                forward={forward}
                isOwner={Boolean(isOwner)}
                showTenant={showTenant}
                check={checks[forward.id]?.configuration === checkConfiguration(forward) && Date.now() - Date.parse(checks[forward.id].checked_at) < 300_000 ? checks[forward.id] : undefined}
                checking={checkTCP.isPending && checkTCP.variables === forward.id}
                onCheck={() => void runCheck(forward)}
                onEdit={() => {
                  setEditing(forward);
                  setFormOpen(true);
                }}
                onToggle={() => setChangingState(forward)}
                onDelete={() => setDeleting(forward)}
                onUsage={() => setUsageForwardId(forward.id)}
              />
            ))}
          </TableBody>
        </Table>
      </DataTable>

      <ForwardFormSheet
        open={formOpen}
        onOpenChange={setFormOpen}
        forward={editing}
        tenants={tenants.data ?? []}
        lines={lines.data ?? []}
        isOwner={Boolean(isOwner)}
      />
      <DeleteForwardDialog
        forward={deleting}
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        onOperation={(operationId) => navigate(`/operations?operation=${encodeURIComponent(operationId)}`)}
      />
      <ConfirmDialog
        open={changingState !== null}
        onOpenChange={(open) => !open && setChangingState(null)}
        title={changingState?.lifecycle === "active" ? "暂停这条转发？" : "恢复这条转发？"}
        description={
          changingState?.lifecycle === "active"
            ? "提交后不再接受新连接。是否已经生效，以状态显示为准。"
            : "提交后重新接受新连接。页面会等机器确认，不会提交成功就当作已生效。"
        }
        confirmLabel={changingState?.lifecycle === "active" ? "提交暂停请求" : "提交恢复请求"}
        destructive={false}
        loading={setEnabled.isPending}
        onConfirm={async () => {
          if (!changingState) return;
          try {
            await setEnabled.mutateAsync({
              id: changingState.id,
              enabled: changingState.lifecycle !== "active",
              resourceVersion: changingState.resource_version,
            });
            setChangingState(null);
          } catch (error) {
            if (error instanceof ApiError) toast.error(error.message);
          }
        }}
      />
      <ForwardUsageSheet
        forwardId={usageForwardId}
        open={usageForwardId !== null}
        onOpenChange={(open) => !open && setUsageForwardId(null)}
        isOwner={Boolean(isOwner)}
      />
    </PageBody>
  );
}

// 一次 TCP 建连不能代表后来修改的目标，也不能覆盖配置同步或失联状态。
function checkConfiguration(forward: Forward) {
  return JSON.stringify([forward.resource_version, forward.target, forward.protocols, forward.node_status]);
}

function ForwardRow({
  forward,
  isOwner,
  showTenant,
  check,
  checking,
  onCheck,
  onEdit,
  onToggle,
  onDelete,
  onUsage,
}: {
  forward: Forward;
  isOwner: boolean;
  showTenant: boolean;
  check?: ForwardTCPCheck;
  checking: boolean;
  onCheck: () => void;
  onEdit: () => void;
  onToggle: () => void;
  onDelete: () => void;
  onUsage: () => void;
}) {
  const edit = actionState(forward, "edit");
  const editPort = actionState(forward, "edit_port");
  const remove = actionState(forward, "delete");
  const forceRemove = actionState(forward, "force_delete");
  const canEdit = edit.allowed || editPort.allowed;
  const canDelete = remove.allowed || forceRemove.allowed;
  const canPause = actionState(forward, "pause").allowed;
  const canResume = actionState(forward, "resume").allowed;
  const supportsTCP = forward.protocols.includes("tcp");

  return (
    <TableRow>
      {/* 健康状况用行首一个圆点表达，不再占一个标签位置 */}
      <TableCell data-label="状态" data-card-indicator="true" className="pr-0">
        <StatusDotSummary state={forward} showNodeStatus={isOwner} />
      </TableCell>

      {/*
       * 不再放复制图标：每行一个图标是整张表最重复、也最不重要的元素。
       * 地址和端口各自是一个可点的目标——点 IP 只拿 IP，点端口只拿端口，
       * 因为这两样在实际使用里从来不是一起被粘贴的。
       */}
      <TableCell data-label="客户端访问地址" data-card-primary="true">
        <CopyEndpoint
          address={forward.access_endpoint.address}
          port={forward.access_endpoint.port}
          what="客户端访问地址"
          className="font-medium"
        />
      </TableCell>

      <TableCell data-label="目标地址">
        <CopyEndpoint address={forward.target.address} port={forward.target.port} what="目标地址" />
      </TableCell>

      <TableCell data-label="线路">
        {isOwner ? (
          <Link
            className="truncate rounded-sm text-body-sm underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            to={`/lines?line=${encodeURIComponent(forward.line_id)}`}
          >
            {forward.line_name}
          </Link>
        ) : (
          <span className="truncate text-body-sm">{forward.line_name}</span>
        )}
      </TableCell>

      {/* Owner 管着多个租户，「这条是谁的」是高频信息，单独一列而不是塞成第二行 */}
      {showTenant ? (
        <TableCell data-label="租户" className="truncate text-body-sm text-muted-foreground">
          {forward.tenant_id === "owner" ? "管理员自用" : forward.tenant_name}
        </TableCell>
      ) : null}

      <TableCell data-label="协议">
        <span className="flex flex-nowrap gap-1">
          {forward.protocols.map((item) => (
            <Badge key={item} variant="outline" className="font-mono uppercase">
              {item}
            </Badge>
          ))}
        </span>
      </TableCell>

      {/*
       * 每行都写出状态，和原型一致。原来只在异常时才有内容，
       * 十行里九行是空的——一整列的留白，读的人还得自己推断「空 = 正常」。
       * 颜色由行首那个点承担，这里只出字，不再画第二个点、也不上徽章。
       */}
      <TableCell data-label="状态">
        {/*
         * 检查结果放这一列，不放在目标地址后面。
         * 一次性诊断只作补充，不能盖住后端返回的设定状态和同步状态。
         */}
        <StatusSummary state={forward} showNodeStatus={isOwner} plain />
        {check ? (
          <div className="mt-1 space-y-0.5" aria-label="最近一次目标检测">
            <TCPCheckResult value={check} />
            <p className="text-[0.6875rem] text-muted-foreground" title={formatDateTime(check.checked_at)}>
              检测于 {new Date(check.checked_at).toLocaleTimeString("zh-CN", { hour12: false })}
            </p>
          </div>
        ) : null}
      </TableCell>

      <TableCell data-card-actions="true">
        <div className="flex items-center justify-end">
          <Button variant="ghost" size="icon" className="size-8" onClick={onUsage} aria-label={`查看转发 ${forward.id} 详情`}>
            <BarChart3 className="size-4" aria-hidden />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="size-8" aria-label={`管理转发 ${forward.id}`}>
                <MoreHorizontal aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              <DropdownMenuItem onClick={onUsage}>
                <BarChart3 aria-hidden />
                查看详情与流量
              </DropdownMenuItem>
              {/*
               * 检查目标是诊断动作，不是高频操作。放在行内会让目标地址列
               * 一行有一行没有，参差不齐——它正是那一列不齐的原因。
               */}
              {supportsTCP ? (
                <DropdownMenuItem disabled={checking} onSelect={(event) => { event.preventDefault(); onCheck(); }}>
                  {checking ? <LoaderCircle className="animate-spin" aria-hidden /> : <Radar aria-hidden />}
                  {checking ? "正在检查目标…" : "检查目标是否可连接"}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled={!canEdit} onClick={onEdit}>
                <GuardedMenuItemLabel
                  icon={<Pencil className="size-4" aria-hidden />}
                  label={`编辑转发${editPort.allowed ? " / 入口端口" : ""}`}
                  reason={canEdit ? null : edit.reason}
                />
              </DropdownMenuItem>
              {canPause ? (
                <DropdownMenuItem onClick={onToggle}>
                  <Pause aria-hidden />
                  暂停转发
                </DropdownMenuItem>
              ) : null}
              {canResume ? (
                <DropdownMenuItem onClick={onToggle}>
                  <Play aria-hidden />
                  恢复转发
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem className="text-destructive focus:text-destructive" disabled={!canDelete} onClick={onDelete}>
                <GuardedMenuItemLabel
                  icon={<Trash2 className="size-4" aria-hidden />}
                  label={forward.lifecycle === "draining" ? "立即结束并清理" : "删除转发"}
                  reason={canDelete ? null : remove.reason}
                />
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </TableCell>
    </TableRow>
  );
}

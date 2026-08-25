import { AlertTriangle, ArrowLeftRight, CheckCircle2, CircleDashed, ListChecks, MoreHorizontal, OctagonX } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { EmptyState } from "@/components/shared/empty-state";
import { ErrorState } from "@/components/shared/error-state";
import { PageHeader } from "@/components/shared/page-header";
import { hasAllowedAction, ResourceStateBadges, ResourceStatePanel } from "@/components/shared/resource-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useMe } from "@/features/auth/hooks";
import type { CleanupOperation, Operation } from "@/lib/api/types";
import { formatDateTime, formatRelative } from "@/lib/utils";
import { useAbandonOperation, useOperations } from "./hooks";

function operationName(operation: Operation) {
  if (operation.kind === "forward_cleanup") return operation.mode === "force" ? "立即删除清理" : "平滑删除清理";
  return "配置下发";
}

function operationError(operation: Operation) {
  return operation.kind === "forward_cleanup" ? operation.last_error : operation.failure_message;
}

const cleanupNodeLabels: Record<string, string> = {
  pending: "等待确认",
  retrying: "正在重试",
  applied: "已清理",
  failed: "清理失败",
  permanent_error: "永久失败",
  upgrade_required: "需要升级 Agent",
};

function operationKey(operation: Operation) {
  return `${operation.kind}:${operation.id}`;
}

function OperationIcon({ operation }: { operation: Operation }) {
  if (operation.operation_status === "completed") return <CheckCircle2 className="size-4 text-success" aria-hidden />;
  if (["failed", "upgrade_required", "abandoned"].includes(operation.operation_status)) return <OctagonX className="size-4 text-destructive" aria-hidden />;
  return <CircleDashed className="size-4 animate-spin text-warning" aria-hidden />;
}

function OperationDetail({ operation, open, onOpenChange, owner }: { operation: Operation | null; open: boolean; onOpenChange: (open: boolean) => void; owner: boolean }) {
  const [confirmAbandon, setConfirmAbandon] = useState(false);
  const abandon = useAbandonOperation();
  if (!operation) return null;
  const cleanup = operation.kind === "forward_cleanup" ? operation : null;
  const error = operationError(operation);
  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent className="overflow-y-auto sm:max-w-lg">
          <SheetHeader>
            <SheetTitle className="flex items-center gap-2"><OperationIcon operation={operation} />{operationName(operation)}</SheetTitle>
            <SheetDescription>后台任务不会因为关闭页面而停止。未完成任务会自动刷新。</SheetDescription>
          </SheetHeader>
          <div className="mt-5 space-y-5">
            <ResourceStatePanel state={operation} showNodeStatus={owner} />
            <section className="surface-section">
              <h3 className="section-title">任务信息</h3>
              <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
                <div><dt className="field-label">操作编号</dt><dd className="technical-value mt-1 break-all">{operation.id}</dd></div>
                <div><dt className="field-label">目标</dt><dd className="technical-value mt-1 break-all">{operation.resource_type}:{operation.resource_id}</dd></div>
                <div><dt className="field-label">创建时间</dt><dd className="mt-1">{formatDateTime(operation.created_at)}</dd></div>
                <div><dt className="field-label">当前进度</dt><dd className="mt-1 tabular-nums">{operation.applied_nodes} 已确认 / {operation.pending_nodes} 待确认</dd></div>
                {cleanup ? <div><dt className="field-label">客户端访问地址</dt><dd className="technical-value mt-1">{cleanup.access_endpoint.address}:{cleanup.access_endpoint.port}</dd></div> : null}
                {cleanup && owner && cleanup.listen_address ? <div><dt className="field-label">原节点接收地址</dt><dd className="technical-value mt-1">{cleanup.listen_address}:{cleanup.listen_port}</dd></div> : null}
              </dl>
            </section>
            {error ? (
              <section role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 p-4">
                <h3 className="flex items-center gap-2 text-sm font-semibold text-destructive"><AlertTriangle className="size-4" aria-hidden />任务错误</h3>
                <p className="mt-2 break-words text-sm leading-6 text-muted-foreground">{error}</p>
              </section>
            ) : null}
            {cleanup?.nodes?.length && owner ? (
              <section className="surface-section">
                <h3 className="section-title">涉及节点</h3>
                <ul className="mt-3 divide-y">
                  {cleanup.nodes.map((node) => (
                    <li key={node.node_id} className="py-3 text-sm">
                      <div className="flex items-center justify-between gap-3"><span className="technical-value">{node.node_id}</span><Badge variant={node.status === "applied" ? "success" : node.error_code ? "destructive" : "warning"}>{cleanupNodeLabels[node.status] ?? node.status}</Badge></div>
                      {node.error_message ? <p className="mt-1 text-xs leading-5 text-destructive">{node.error_message}</p> : null}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            {owner && cleanup && hasAllowedAction(cleanup, "abandon") ? (
              <section className="rounded-xl border border-destructive/30 p-4">
                <h3 className="text-sm font-semibold text-destructive">放弃后台清理</h3>
                <p className="mt-1 text-sm leading-6 text-muted-foreground">仅在节点永久丢失且无法继续清理时使用。此操作不会删除离线机器上的残留规则。</p>
                <Button className="mt-3" variant="destructive" onClick={() => setConfirmAbandon(true)}><OctagonX aria-hidden />放弃清理</Button>
              </section>
            ) : null}
          </div>
        </SheetContent>
      </Sheet>
      <ConfirmDialog
        open={confirmAbandon}
        onOpenChange={setConfirmAbandon}
        title="确认放弃后台清理？"
        description="离线节点上可能仍保留转发规则；节点以后恢复连接时，Controller 也不会再自动清理这些规则。请确认你愿意自行处理残留风险。"
        confirmLabel="确认承担残留风险并放弃"
        loading={abandon.isPending}
        onConfirm={async () => {
          if (!cleanup) return;
          try {
            await abandon.mutateAsync(cleanup.id);
            setConfirmAbandon(false);
          } catch {
            // Mutation reports the API error.
          }
        }}
      />
    </>
  );
}

export function OperationsPage() {
  const { data: me } = useMe();
  const owner = me?.account.role === "owner";
  const operations = useOperations();
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const requested = searchParams.get("operation");
  const items = operations.data ?? [];
  const selected = useMemo(() => selectedKey ? items.find((operation) => operationKey(operation) === selectedKey) ?? null : null, [items, selectedKey]);
  const activeCount = useMemo(() => items.filter((item) => !["completed", "failed", "abandoned", "upgrade_required"].includes(item.operation_status)).length, [items]);

  useEffect(() => {
    if (!requested || !operations.data) return;
    const match = operations.data.find((item) => String(item.id) === requested);
    if (match) setSelectedKey(operationKey(match));
    const next = new URLSearchParams(searchParams);
    next.delete("operation");
    setSearchParams(next, { replace: true });
  }, [operations.data, requested, searchParams, setSearchParams]);

  return (
    <div>
      <PageHeader title="操作记录" description="查看配置下发与转发清理的真实进度；长期状态留在这里，不依赖短暂提示。" />
      {activeCount ? <div className="mb-4 flex items-center gap-2 rounded-xl border border-warning/30 bg-warning/5 px-4 py-3 text-sm"><CircleDashed className="size-4 animate-spin text-warning" aria-hidden />{activeCount} 项后台任务仍在进行，页面会自动刷新。</div> : null}
      <Card>
        {operations.isPending ? <div className="space-y-2 p-4">{Array.from({ length: 5 }).map((_, index) => <Skeleton key={index} className="h-12" />)}</div> : operations.isError ? <div className="p-4"><ErrorState error={operations.error} onRetry={() => operations.refetch()} /></div> : items.length === 0 ? <div className="p-4"><EmptyState icon={ListChecks} title="还没有后台操作" description="配置同步和删除清理任务会在这里保留可追踪记录。" /></div> : (
          <Table className="responsive-card-table min-w-[760px]">
            <TableHeader><TableRow><TableHead>操作</TableHead><TableHead>目标</TableHead><TableHead>状态</TableHead><TableHead>{owner ? "节点进度" : "确认进度"}</TableHead><TableHead>创建时间</TableHead><TableHead className="w-12"><span className="sr-only">操作</span></TableHead></TableRow></TableHeader>
            <TableBody>{items.map((operation) => (
              <TableRow key={`${operation.kind}-${operation.id}`}>
                <TableCell data-label="操作" data-card-primary="true"><div className="flex items-center gap-2 font-medium"><OperationIcon operation={operation} />{operationName(operation)}</div><div className="technical-value mt-1 text-xs">{operation.id}</div></TableCell>
                <TableCell data-label="目标"><div className="flex items-center gap-1.5"><ArrowLeftRight className="size-3.5 text-muted-foreground" aria-hidden /><span className="technical-value text-xs">{operation.resource_id}</span></div></TableCell>
                <TableCell data-label="状态"><ResourceStateBadges state={operation} showNodeStatus={owner} /></TableCell>
                <TableCell data-label={owner ? "节点进度" : "确认进度"} className="tabular-nums">{operation.applied_nodes} / {operation.applied_nodes + operation.pending_nodes}</TableCell>
                <TableCell data-label="创建时间" title={formatDateTime(operation.created_at)}>{formatRelative(operation.created_at)}</TableCell>
                <TableCell data-card-actions="true"><DropdownMenu><DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label={`查看操作 ${operation.id}`} title="查看操作详情"><MoreHorizontal aria-hidden /></Button></DropdownMenuTrigger><DropdownMenuContent align="end"><DropdownMenuItem onClick={() => setSelectedKey(operationKey(operation))}>查看详情</DropdownMenuItem></DropdownMenuContent></DropdownMenu></TableCell>
              </TableRow>
            ))}</TableBody>
          </Table>
        )}
      </Card>
      <OperationDetail operation={selected} open={selected !== null} onOpenChange={(open) => !open && setSelectedKey(null)} owner={owner} />
    </div>
  );
}

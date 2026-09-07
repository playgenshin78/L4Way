import { AlertTriangle, CheckCircle2, CircleDashed, ListChecks, OctagonX } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";

import { actionState } from "@/components/shared/action-guard";
import { Callout } from "@/components/shared/callout";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { ClickableTableRow, DataTable, RowOpenButton } from "@/components/shared/data-table";
import { DataTablePagination } from "@/components/shared/data-table-pagination";
import { DescriptionItem, DescriptionList } from "@/components/shared/description-list";
import { PageBody, Section } from "@/components/shared/layout";
import { PageHeader } from "@/components/shared/page-header";
import { ResourceStatePanel, StatusSummary } from "@/components/shared/resource-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useMe } from "@/features/auth/hooks";
import type { Operation } from "@/lib/api/types";
import { formatDateTime, formatRelative } from "@/lib/utils";
import { useAbandonOperation, useOperations } from "./hooks";

function operationName(operation: Operation) {
  if (operation.kind === "forward_cleanup") return operation.mode === "force" ? "立即删除清理" : "平滑删除清理";
  return "配置同步";
}

function operationError(operation: Operation) {
  return operation.kind === "forward_cleanup" ? operation.last_error : operation.failure_message;
}

const cleanupNodeLabels: Record<string, string> = {
  queued: "等待下发",
  pending: "等待确认",
  retrying: "正在重试",
  retryable_error: "等待重试",
  applied: "已清理",
  failed: "清理失败",
  permanent_error: "永久失败",
  upgrade_required: "需要升级 Agent",
};

function operationKey(operation: Operation) {
  return `${operation.kind}:${operation.id}`;
}

function OperationIcon({ operation }: { operation: Operation }) {
  if (operation.operation_status === "completed") return <CheckCircle2 className="size-4 shrink-0 text-ok-ink" aria-hidden />;
  if (["failed", "upgrade_required", "abandoned"].includes(operation.operation_status)) {
    return <OctagonX className="size-4 shrink-0 text-danger-ink" aria-hidden />;
  }
  return <CircleDashed className="size-4 shrink-0 animate-spin text-info-ink" aria-hidden />;
}

function OperationDetail({
  operation,
  open,
  onOpenChange,
  owner,
}: {
  operation: Operation | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  owner: boolean;
}) {
  const [confirmAbandon, setConfirmAbandon] = useState(false);
  const abandon = useAbandonOperation();
  if (!operation) return null;
  const cleanup = operation.kind === "forward_cleanup" ? operation : null;
  const operationNodes = operation.nodes ?? [];
  const canAbandon = actionState(cleanup, "abandon").allowed;
  const error = operationError(operation);

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent className="overflow-y-auto sm:max-w-lg">
          <SheetHeader>
            <SheetTitle className="flex items-center gap-2">
              <OperationIcon operation={operation} />
              {operationName(operation)}
            </SheetTitle>
            <SheetDescription>关掉页面不会中断这些任务。没完成的会自动刷新进度。</SheetDescription>
          </SheetHeader>

          <PageBody className="mt-section">
            <ResourceStatePanel state={operation} showNodeStatus={owner} />

            <section className="surface-section">
              <h3 className="section-title">任务信息</h3>
              <DescriptionList className="mt-field">
                <DescriptionItem term="操作编号" mono>{operation.id}</DescriptionItem>
                <DescriptionItem term="目标" mono>{operation.resource_type}:{operation.resource_id}</DescriptionItem>
                <DescriptionItem term="创建时间">{formatDateTime(operation.created_at)}</DescriptionItem>
                <DescriptionItem term="最后更新">{formatDateTime(operation.updated_at)}</DescriptionItem>
                <DescriptionItem term="当前进度" mono>
                  {operation.applied_nodes} 已确认 / {operation.pending_nodes} 待确认
                </DescriptionItem>
                {cleanup ? (
                  <DescriptionItem term="客户端访问地址" mono>
                    {cleanup.access_endpoint.address}:{cleanup.access_endpoint.port}
                  </DescriptionItem>
                ) : null}
                {cleanup && owner && cleanup.listen_address ? (
                  <DescriptionItem term="原节点接收地址" mono>
                    {cleanup.listen_address}:{cleanup.listen_port}
                  </DescriptionItem>
                ) : null}
              </DescriptionList>
            </section>

            {error ? (
              <Callout tone="danger" title="任务错误" icon={AlertTriangle}>
                <span className="break-words">{error}</span>
              </Callout>
            ) : null}

            {operationNodes.length && owner ? (
              <section className="surface-section">
                <h3 className="section-title">涉及节点</h3>
                <ul className="mt-field divide-y">
                  {operationNodes.map((node) => (
                    <li key={node.node_id} className="py-3 first:pt-0 last:pb-0">
                      <div className="flex items-center justify-between gap-3">
                        <span className="technical-value">{node.node_id}</span>
                        <Badge variant={node.status === "applied" ? "success" : node.error_code ? "destructive" : "warning"}>
                          {cleanupNodeLabels[node.status] ?? node.status}
                        </Badge>
                      </div>
                      {node.error_message ? (
                        <p className="mt-1 text-body-sm text-danger-ink">{node.error_message}</p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            {owner && cleanup && canAbandon ? (
              <Section title="放弃后台清理" headingLevel="h3" className="rounded-xl border border-danger-line p-card">
                <p className="text-body-sm text-muted-foreground">
                  只有在机器彻底回不来、清理无法继续时才用。它不会删掉那台机器上剩下的规则。
                </p>
                <div>
                  <Button variant="destructive" onClick={() => setConfirmAbandon(true)}>
                    <OctagonX aria-hidden />
                    放弃清理
                  </Button>
                </div>
              </Section>
            ) : null}
          </PageBody>
        </SheetContent>
      </Sheet>

      <ConfirmDialog
        open={confirmAbandon}
        onOpenChange={setConfirmAbandon}
        title="确认放弃后台清理？"
        description="那台离线机器上可能还留着转发规则。就算它以后重新连上，服务端也不会再自动清理。请确认你愿意自己处理。"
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

/** 「这条记录动的是什么东西」——resource_type 是内部词，这里翻成列表里该出现的说法 */
function operationTargetKind(operation: Operation): string {
  return operation.kind === "forward_cleanup" ? "转发端点" : "配置计划";
}

/**
 * 拿一个用户能对上号的标识。
 * 清理任务有客户端访问地址，那就是他在转发列表里看到的同一串；
 * 集群配置任务没有这种东西，只能给计划名。
 */
function operationTargetName(operation: Operation): string {
  if (operation.kind === "forward_cleanup" && operation.access_endpoint) {
    return `${operation.access_endpoint.address}:${operation.access_endpoint.port}`;
  }
  return operation.resource_id;
}

export function OperationsPage() {
  const { data: me } = useMe();
  const owner = me?.account.role === "owner";
  const operations = useOperations();
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const requested = searchParams.get("operation");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const items = operations.data ?? [];
  const filtered = items.filter((item) => {
    const state = item.operation_status;
    const matchesState = filter === "all" || (filter === "completed" ? state === "completed" : filter === "attention" ? ["failed", "abandoned", "upgrade_required"].includes(state) : !["completed", "failed", "abandoned", "upgrade_required"].includes(state));
    return matchesState && `${item.id} ${operationName(item)} ${operationTargetName(item)}`.toLowerCase().includes(search.trim().toLowerCase());
  });
  const visiblePage = Math.min(page, Math.max(1, Math.ceil(filtered.length / pageSize)));
  const visibleItems = filtered.slice((visiblePage - 1) * pageSize, visiblePage * pageSize);
  const selected = useMemo(
    () => (selectedKey ? items.find((operation) => operationKey(operation) === selectedKey) ?? null : null),
    [items, selectedKey],
  );
  const activeCount = useMemo(
    () => items.filter((item) => !["completed", "failed", "abandoned", "upgrade_required"].includes(item.operation_status)).length,
    [items],
  );

  useEffect(() => {
    if (!requested || !operations.data) return;
    const match = operations.data.find((item) => String(item.id) === requested);
    if (match) setSelectedKey(operationKey(match));
    const next = new URLSearchParams(searchParams);
    next.delete("operation");
    setSearchParams(next, { replace: true });
  }, [operations.data, requested, searchParams, setSearchParams]);

  return (
    <PageBody>
      <PageHeader title="操作记录" />

      {activeCount ? (
        <Callout tone="info" icon={CircleDashed} title={`${activeCount} 项后台任务仍在进行`}>
          页面会自动刷新，关闭页面也不会中断这些任务。
        </Callout>
      ) : null}

      <DataTable
        query={operations}
        isEmpty={filtered.length === 0}
        toolbar={<>
          <Input value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} aria-label="搜索操作记录" placeholder="搜索操作编号或对象…" className="sm:max-w-xs" />
          <Select value={filter} onValueChange={(value) => { setFilter(value); setPage(1); }}>
            <SelectTrigger className="w-40" aria-label="按任务状态筛选"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部状态</SelectItem>
              <SelectItem value="active">进行中</SelectItem>
              <SelectItem value="attention">失败 / 需处理</SelectItem>
              <SelectItem value="completed">已完成</SelectItem>
            </SelectContent>
          </Select>
          {search || filter !== "all" ? <Button variant="ghost" size="sm" onClick={() => { setSearch(""); setFilter("all"); setPage(1); }}>清除筛选</Button> : null}
        </>}
        pagination={<DataTablePagination page={visiblePage} pageSize={pageSize} total={filtered.length} onPageChange={setPage} pageSizeOptions={[10, 20, 50]} onPageSizeChange={(value) => { setPageSize(value); setPage(1); }} />}
        rowHeight="compact"
        empty={{
          icon: ListChecks,
          title: items.length ? "没有匹配的后台任务" : "还没有后台任务",
          description: items.length ? "调整状态或搜索内容，即可查看其他记录。" : "配置同步和删除清理任务会在这里保留可追踪记录。",
        }}
      >
        <Table className="responsive-card-table min-w-[48rem]">
          <TableHeader>
            <TableRow>
              <TableHead>操作</TableHead>
              <TableHead>对象</TableHead>
              <TableHead>状态</TableHead>
              <TableHead>{owner ? "节点进度" : "确认进度"}</TableHead>
              <TableHead>最后更新</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visibleItems.map((operation) => (
              <ClickableTableRow key={`${operation.kind}-${operation.id}`} onOpen={() => setSelectedKey(operationKey(operation))} label={`查看操作 ${operation.id}`}>
                <TableCell data-label="操作" data-card-primary="true">
                  {/* 任务编号不再占一行：cleanup-demo-pending 这种串对读的人没有意义，
                      要查的时候点开详情里有 */}
                  <RowOpenButton
                    onOpen={() => setSelectedKey(operationKey(operation))}
                    label={`查看操作 ${operation.id} 详情`}
                    className="flex items-center gap-2"
                  >
                    <OperationIcon operation={operation} />
                    {operationName(operation)}
                  </RowOpenButton>
                </TableCell>

                <TableCell data-label="对象">
                  {/* 先说这是什么，再给能对上号的那串字。
                      清理任务给的是客户端访问地址，不是 fw-xxxx 这个内部编号 */}
                  <div className="text-body-sm">{operationTargetKind(operation)}</div>
                  <div className="technical-value mt-0.5 text-muted-foreground">{operationTargetName(operation)}</div>
                </TableCell>

                <TableCell data-label="状态">
                  <StatusSummary state={operation} showNodeStatus={owner} stacked />
                </TableCell>

                <TableCell data-label={owner ? "节点进度" : "确认进度"} className="tabular-nums">
                  {operation.applied_nodes} / {operation.applied_nodes + operation.pending_nodes}
                </TableCell>

                <TableCell data-label="最后更新" title={formatDateTime(operation.updated_at)}>
                  {formatRelative(operation.updated_at)}
                </TableCell>
              </ClickableTableRow>
            ))}
          </TableBody>
        </Table>
      </DataTable>

      <OperationDetail
        operation={selected}
        open={selected !== null}
        onOpenChange={(open) => !open && setSelectedKey(null)}
        owner={owner}
      />
    </PageBody>
  );
}

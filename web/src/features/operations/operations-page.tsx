import { AlertTriangle, ArrowLeftRight, CheckCircle2, CircleDashed, ListChecks, OctagonX } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";

import { actionState } from "@/components/shared/action-guard";
import { Callout } from "@/components/shared/callout";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { ClickableTableRow, DataTable, RowOpenButton } from "@/components/shared/data-table";
import { DescriptionItem, DescriptionList } from "@/components/shared/description-list";
import { PageBody, Section } from "@/components/shared/layout";
import { PageHeader } from "@/components/shared/page-header";
import { ResourceStatePanel, StatusSummary } from "@/components/shared/resource-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useMe } from "@/features/auth/hooks";
import type { Operation } from "@/lib/api/types";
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
  const cleanup = operation?.kind === "forward_cleanup" ? operation : null;
  const canAbandon = actionState(cleanup, "abandon").allowed;
  if (!operation) return null;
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
            <SheetDescription>后台任务不会因为关闭页面而停止。未完成任务会自动刷新。</SheetDescription>
          </SheetHeader>

          <PageBody className="mt-section">
            <ResourceStatePanel state={operation} showNodeStatus={owner} />

            <section className="surface-section">
              <h3 className="section-title">任务信息</h3>
              <DescriptionList className="mt-field">
                <DescriptionItem term="操作编号" mono>{operation.id}</DescriptionItem>
                <DescriptionItem term="目标" mono>{operation.resource_type}:{operation.resource_id}</DescriptionItem>
                <DescriptionItem term="创建时间">{formatDateTime(operation.created_at)}</DescriptionItem>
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

            {cleanup?.nodes?.length && owner ? (
              <section className="surface-section">
                <h3 className="section-title">涉及节点</h3>
                <ul className="mt-field divide-y">
                  {cleanup.nodes.map((node) => (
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
                  仅在节点永久丢失且无法继续清理时使用。此操作不会删除离线机器上的残留规则。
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
      <PageHeader title="操作记录" description="查看配置下发与转发清理的真实进度；长期状态留在这里，不依赖短暂提示。" />

      {activeCount ? (
        <Callout tone="info" icon={CircleDashed} title={`${activeCount} 项后台任务仍在进行`}>
          页面会自动刷新，关闭页面也不会中断这些任务。
        </Callout>
      ) : null}

      <DataTable
        query={operations}
        isEmpty={items.length === 0}
        rowHeight="compact"
        empty={{
          icon: ListChecks,
          title: "还没有后台操作",
          description: "配置同步和删除清理任务会在这里保留可追踪记录。",
        }}
      >
        <Table className="responsive-card-table min-w-[48rem]">
          <TableHeader>
            <TableRow>
              <TableHead>操作</TableHead>
              <TableHead>目标</TableHead>
              <TableHead>状态</TableHead>
              <TableHead>{owner ? "节点进度" : "确认进度"}</TableHead>
              <TableHead>创建时间</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((operation) => (
              <ClickableTableRow key={`${operation.kind}-${operation.id}`} onOpen={() => setSelectedKey(operationKey(operation))} label={`查看操作 ${operation.id}`}>
                <TableCell data-label="操作" data-card-primary="true">
                  <RowOpenButton
                    onOpen={() => setSelectedKey(operationKey(operation))}
                    label={`查看操作 ${operation.id} 详情`}
                    className="flex items-center gap-2"
                  >
                    <OperationIcon operation={operation} />
                    {operationName(operation)}
                  </RowOpenButton>
                  <div className="technical-value mt-1 text-muted-foreground">{operation.id}</div>
                </TableCell>

                <TableCell data-label="目标">
                  <div className="flex items-center gap-1.5">
                    <ArrowLeftRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="technical-value">{operation.resource_id}</span>
                  </div>
                </TableCell>

                <TableCell data-label="状态">
                  <StatusSummary state={operation} showNodeStatus={owner} />
                </TableCell>

                <TableCell data-label={owner ? "节点进度" : "确认进度"} className="tabular-nums">
                  {operation.applied_nodes} / {operation.applied_nodes + operation.pending_nodes}
                </TableCell>

                <TableCell data-label="创建时间" title={formatDateTime(operation.created_at)}>
                  {formatRelative(operation.created_at)}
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

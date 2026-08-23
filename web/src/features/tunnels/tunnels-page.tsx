import { Cable, Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { DataTablePagination } from "@/components/shared/data-table-pagination";
import { EmptyState } from "@/components/shared/empty-state";
import { ErrorState } from "@/components/shared/error-state";
import { PageHeader } from "@/components/shared/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useForwards } from "@/features/forwards/hooks";
import { useNodes } from "@/features/nodes/hooks";
import { useFabricConnections } from "@/features/nodes/fabric-hooks";
import { useAllTenants } from "@/features/tenants/hooks";
import { useOnline } from "@/lib/hooks/use-online";
import type { Line } from "@/lib/api/types";
import { LineFormDialog } from "./tunnel-form-dialog";
import { useDeleteLine, useLines } from "./hooks";

export function LinesPage() {
  const online = useOnline();
  const lines = useLines();
  const nodes = useNodes();
  const fabricConnections = useFabricConnections();
  const tenants = useAllTenants();
  const forwards = useForwards({ page: 1, page_size: 200 });
  const remove = useDeleteLine();
  const [editing, setEditing] = useState<Line | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [deleting, setDeleting] = useState<Line | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const tenantNames = new Map((tenants.data ?? []).map((tenant) => [tenant.id, tenant.display_name]));
  const usedLineIDs = new Set((forwards.data?.items ?? []).flatMap((forward) => forward.line_id ? [forward.line_id] : []));
  const allItems = lines.data ?? [];
  const items = allItems.slice((page - 1) * pageSize, page * pageSize);

  useEffect(() => {
    const lastPage = Math.max(1, Math.ceil(allItems.length / pageSize));
    if (page > lastPage) setPage(lastPage);
  }, [allItems.length, page, pageSize]);

  return (
    <div>
      <PageHeader
        title="线路"
        description="管理员预设转发入口，租户创建转发时只需选择线路。"
        actions={
          <Button
            disabled={!online}
            onClick={() => {
              setEditing(null);
              setFormOpen(true);
            }}
          >
            <Plus aria-hidden />
            创建线路
          </Button>
        }
      />
      <Card>
        {lines.isPending || nodes.isPending || tenants.isPending ? (
          <div className="space-y-2 p-4" aria-busy="true" aria-label="加载中">
            {Array.from({ length: 3 }).map((_, index) => <Skeleton key={index} className="h-12 w-full" />)}
          </div>
        ) : lines.isError ? (
          <div className="p-4"><ErrorState error={lines.error} onRetry={() => lines.refetch()} /></div>
        ) : allItems.length === 0 ? (
          <div className="p-4">
            <EmptyState
              icon={Cable}
              title="还没有线路"
              description="先选择入口节点、入口 IP 和自动端口范围。"
              action={
                <Button
                  size="sm"
                  disabled={!online}
                  onClick={() => {
                    setEditing(null);
                    setFormOpen(true);
                  }}
                >
                  <Plus aria-hidden />
                  创建线路
                </Button>
              }
            />
          </div>
        ) : (
          <>
            <Table className="responsive-card-table min-w-[760px]">
            <TableHeader>
              <TableRow>
                <TableHead>线路</TableHead>
                <TableHead>类型</TableHead>
                <TableHead>对外入口</TableHead>
                <TableHead>自动端口</TableHead>
                <TableHead>可用租户</TableHead>
                <TableHead>状态</TableHead>
                <TableHead className="w-24"><span className="sr-only">操作</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((line) => (
                <TableRow key={line.id}>
                  <TableCell data-label="线路" data-card-primary="true">
                    <div className="font-medium">{line.name}</div>
                    <div className="break-all font-mono text-xs text-muted-foreground">{line.id}</div>
                  </TableCell>
                  <TableCell data-label="类型"><Badge variant="outline">{line.type === "relay" ? "中转线路" : "直连线路"}</Badge></TableCell>
                  <TableCell data-label="对外入口" className="font-mono text-xs">{line.listen_address}</TableCell>
                  <TableCell data-label="自动端口" className="font-mono text-xs">{line.port_start}–{line.port_end}</TableCell>
                  <TableCell data-label="可用租户" className="text-xs">
                    {line.tenant_ids && line.tenant_ids.length
                      ? line.tenant_ids.map((id) => tenantNames.get(id) ?? id).join("、")
                      : <span className="text-muted-foreground">未分配</span>}
                  </TableCell>
                  <TableCell data-label="状态"><Badge variant={line.allow_new_forwards ? "success" : "secondary"}>{line.allow_new_forwards ? "允许新建" : "停止新建"}</Badge></TableCell>
                  <TableCell data-label="操作" data-card-actions="true">
                    <div className="flex justify-end gap-1">
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`编辑线路 ${line.name}`}
                        title="编辑线路"
                        disabled={!online}
                        onClick={() => {
                          setEditing(line);
                          setFormOpen(true);
                        }}
                      >
                        <Pencil aria-hidden />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`删除线路 ${line.name}`}
                        title={usedLineIDs.has(line.id) ? "线路正在承载转发，不能删除" : "删除线路"}
                        className="text-destructive hover:text-destructive"
                        disabled={!online || usedLineIDs.has(line.id)}
                        onClick={() => setDeleting(line)}
                      >
                        <Trash2 aria-hidden />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
            </Table>
            <DataTablePagination
              page={page}
              pageSize={pageSize}
              total={allItems.length}
              onPageChange={setPage}
              pageSizeOptions={[10, 20, 50]}
              onPageSizeChange={(nextPageSize) => {
                setPageSize(nextPageSize);
                setPage(1);
              }}
            />
          </>
        )}
      </Card>
      <LineFormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        line={editing}
        nodes={nodes.data?.items ?? []}
        tenants={tenants.data ?? []}
        connections={fabricConnections.data ?? []}
        inUse={Boolean(editing && usedLineIDs.has(editing.id))}
      />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`删除线路「${deleting?.name ?? ""}」？`}
        description="只有未承载任何转发的线路才能删除。"
        confirmLabel="删除线路"
        loading={remove.isPending}
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await remove.mutateAsync({ id: deleting.id, resourceVersion: deleting.resource_version });
            setDeleting(null);
          } catch {
            // toast 已提示
          }
        }}
      />
    </div>
  );
}

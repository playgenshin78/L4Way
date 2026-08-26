import { Cable, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";

import { ActionGuard, GuardedMenuItemLabel, actionState } from "@/components/shared/action-guard";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { ClickableTableRow, DataTable, RowOpenButton } from "@/components/shared/data-table";
import { PageBody } from "@/components/shared/layout";
import { PageHeader } from "@/components/shared/page-header";
import { StatusSummary } from "@/components/shared/resource-state";
import { StatBar, StatBarItem } from "@/components/shared/stat";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useFabricConnections } from "@/features/nodes/fabric-hooks";
import { useNodeOptions } from "@/features/nodes/hooks";
import { useAllTenants } from "@/features/tenants/hooks";
import { getSummary } from "@/lib/api/system";
import type { Line, Tenant } from "@/lib/api/types";
import { LineFormDialog } from "./tunnel-form-dialog";
import { LineDetailSheet } from "./line-detail-sheet";
import { useDeleteLine, useLines } from "./hooks";

export function LinesPage() {
  const lines = useLines();
  const nodes = useNodeOptions();
  const connections = useFabricConnections();
  const tenants = useAllTenants();
  const summary = useQuery({ queryKey: ["summary"], queryFn: getSummary });
  const remove = useDeleteLine();
  const [editing, setEditing] = useState<Line | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [detail, setDetail] = useState<Line | null>(null);
  const [deleting, setDeleting] = useState<Line | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedLine = searchParams.get("line");

  const items = lines.data ?? [];
  const tenantNames = useMemo(
    () => new Map((tenants.data ?? []).map((tenant: Tenant) => [tenant.id, tenant.display_name])),
    [tenants.data],
  );
  const totals = useMemo(
    () => ({
      forwards: items.reduce((total, line) => total + line.forwards_count, 0),
      available: items.reduce((total, line) => total + line.ports_available, 0),
    }),
    [items],
  );
  const currentDetail = detail ? items.find((line) => line.id === detail.id) ?? detail : null;

  useEffect(() => {
    if (!requestedLine || !lines.data) return;
    const match = lines.data.find((line) => line.id === requestedLine);
    if (match) {
      setEditing(match);
      setFormOpen(true);
    }
    const next = new URLSearchParams(searchParams);
    next.delete("line");
    setSearchParams(next, { replace: true });
  }, [lines.data, requestedLine, searchParams, setSearchParams]);

  function openCreate() {
    setEditing(null);
    setFormOpen(true);
  }

  function openEdit(line: Line) {
    setDetail(null);
    setEditing(line);
    setFormOpen(true);
  }

  const createButton = (
    <ActionGuard resource={summary.data?.state} action="create_line" loadingReason="正在读取平台状态，稍后即可创建。">
      <Button onClick={openCreate}>
        <Plus aria-hidden />
        创建线路
      </Button>
    </ActionGuard>
  );

  return (
    <PageBody>
      <PageHeader
        title="线路"
        description="线路由管理员提供，决定用户连哪个地址、以及机器在本地监听哪个地址。创建转发时只需要选一条线路。"
        actions={createButton}
      />

      {items.length ? (
        <StatBar>
          <StatBarItem label="线路" value={items.length} />
          <StatBarItem label="承载转发" value={totals.forwards} />
          <StatBarItem label="可用端口" value={totals.available} tone={totals.available === 0 ? "warn" : "default"} />
        </StatBar>
      ) : null}

      <DataTable
        query={{
          isPending: lines.isPending || nodes.isPending || tenants.isPending,
          isError: lines.isError,
          error: lines.error,
          refetch: () => void lines.refetch(),
        }}
        isEmpty={items.length === 0}
        skeletonRows={4}
        empty={{
          icon: Cable,
          title: "还没有线路",
          description: "先接入并配置节点，再定义客户端访问地址、节点接收地址和端口范围。",
          action: (
            <ActionGuard resource={summary.data?.state} action="create_line" loadingReason="正在读取平台状态，稍后即可创建。">
              <Button size="sm" onClick={openCreate}>
                <Plus aria-hidden />
                创建第一条线路
              </Button>
            </ActionGuard>
          ),
        }}
      >
        <Table className="responsive-card-table min-w-[58rem] table-fixed">
          <TableHeader>
            <TableRow>
              <TableHead className="w-[19%]">线路</TableHead>
              <TableHead className="w-[17%]">客户端访问地址</TableHead>
              <TableHead className="w-[17%]">节点接收地址</TableHead>
              <TableHead className="w-[14%]">端口容量</TableHead>
              <TableHead className="w-[14%]">租户授权</TableHead>
              <TableHead className="w-[14%]">状态</TableHead>
              <TableHead className="w-[5%]">
                <span className="sr-only">操作</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((line) => (
              <LineRow
                key={line.id}
                line={line}
                tenantNames={tenantNames}
                onOpen={() => setDetail(line)}
                onEdit={() => openEdit(line)}
                onDelete={() => setDeleting(line)}
              />
            ))}
          </TableBody>
        </Table>
      </DataTable>

      <LineDetailSheet
        line={currentDetail}
        open={detail !== null}
        onOpenChange={(open) => !open && setDetail(null)}
        tenantNames={tenantNames}
        onEdit={openEdit}
        onDelete={(line) => {
          setDetail(null);
          setDeleting(line);
        }}
      />
      <LineFormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        line={editing}
        nodes={nodes.data ?? []}
        tenants={tenants.data ?? []}
        connections={connections.data ?? []}
      />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`删除线路「${deleting?.name ?? ""}」？`}
        description={
          deleting
            ? `当前精确依赖：${deleting.forwards_count} 条转发，${deleting.ports_used} 个端口占用。只有后端允许删除时才会提交。`
            : ""
        }
        confirmLabel="删除线路"
        loading={remove.isPending}
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await remove.mutateAsync({ id: deleting.id, resourceVersion: deleting.resource_version });
            setDeleting(null);
          } catch {
            /* API error is reported by the mutation. */
          }
        }}
      />
    </PageBody>
  );
}

function LineRow({
  line,
  tenantNames,
  onOpen,
  onEdit,
  onDelete,
}: {
  line: Line;
  tenantNames: Map<string, string>;
  onOpen: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const edit = actionState(line, "edit");
  const remove = actionState(line, "delete");
  const assigned = line.tenant_ids ?? [];

  return (
    <ClickableTableRow onOpen={onOpen} label={`查看线路 ${line.name}`}>
      <TableCell data-label="线路" data-card-primary="true">
        {/* 点名字是「查看」，不是「修改」——编辑入口在详情抽屉和行尾菜单里 */}
        <RowOpenButton onOpen={onOpen} label={`查看线路 ${line.name} 详情`}>
          {line.name}
        </RowOpenButton>
        <div className="mt-1.5 flex items-center gap-1.5">
          <Badge variant="outline">{line.type === "relay" ? "中转" : "直连"}</Badge>
          <span className="technical-value truncate text-muted-foreground" title={line.id}>
            {line.id}
          </span>
        </div>
      </TableCell>

      <TableCell data-label="客户端访问地址">
        <span className="technical-value break-all">{line.access_host}</span>
        <p className="mt-1 text-label normal-case text-muted-foreground">用户连接这里</p>
      </TableCell>

      <TableCell data-label="节点接收地址">
        <span className="technical-value break-all">{line.bind_address ?? "—"}</span>
        <p className="mt-1 truncate text-label normal-case text-muted-foreground" title={line.ingress_node_id}>
          {line.ingress_node_id}
        </p>
      </TableCell>

      <TableCell data-label="端口容量">
        <p className="text-body-sm font-medium tabular-nums">{line.forwards_count} 条转发</p>
        <p className="mt-1 text-label normal-case tabular-nums text-muted-foreground">
          {line.ports_available} 可用 / {line.ports_used} 占用
        </p>
        {line.ports_used > line.forwards_count ? (
          <p className="mt-1 text-label normal-case text-muted-foreground">占用含后台清理保留</p>
        ) : null}
      </TableCell>

      <TableCell data-label="租户授权" className="text-body-sm">
        {assigned.length ? (
          <>
            {assigned.slice(0, 2).map((id) => tenantNames.get(id) ?? id).join("、")}
            {assigned.length > 2 ? <span className="text-muted-foreground"> 等 {assigned.length} 个</span> : null}
          </>
        ) : (
          <span className="text-muted-foreground">未分配</span>
        )}
      </TableCell>

      <TableCell data-label="状态">
        <StatusSummary state={line} />
      </TableCell>

      <TableCell data-card-actions="true">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" aria-label={`管理线路 ${line.name}`} onClick={(event) => event.stopPropagation()}>
              <MoreHorizontal aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            <DropdownMenuItem disabled={!edit.allowed} onClick={onEdit}>
              <GuardedMenuItemLabel icon={<Pencil className="size-4" aria-hidden />} label="编辑线路" reason={edit.reason} />
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-destructive focus:text-destructive" disabled={!remove.allowed} onClick={onDelete}>
              <GuardedMenuItemLabel icon={<Trash2 className="size-4" aria-hidden />} label="删除线路" reason={remove.reason} />
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </TableCell>
    </ClickableTableRow>
  );
}

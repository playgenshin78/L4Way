import { Cable, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { EmptyState } from "@/components/shared/empty-state";
import { ErrorState } from "@/components/shared/error-state";
import { PageHeader } from "@/components/shared/page-header";
import { blockedReasonText, hasAllowedAction, ResourceStateBadges } from "@/components/shared/resource-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useFabricConnections } from "@/features/nodes/fabric-hooks";
import { useNodeOptions } from "@/features/nodes/hooks";
import { useAllTenants } from "@/features/tenants/hooks";
import { getSummary } from "@/lib/api/system";
import type { Line } from "@/lib/api/types";
import { LineFormDialog } from "./tunnel-form-dialog";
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
  const [deleting, setDeleting] = useState<Line | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedLine = searchParams.get("line");
  const items = lines.data ?? [];
  const tenantNames = useMemo(() => new Map((tenants.data ?? []).map((tenant) => [tenant.id, tenant.display_name])), [tenants.data]);
  const totals = useMemo(() => ({ forwards: items.reduce((total, line) => total + line.forwards_count, 0), available: items.reduce((total, line) => total + line.ports_available, 0) }), [items]);
  const canCreate = Boolean(summary.data && hasAllowedAction(summary.data.state, "create_line"));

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

  return (
    <div>
      <PageHeader
        title="线路"
        description="线路是 Owner 提供的入口资源：客户端访问地址与节点接收地址相互独立，转发只需选择线路。"
        actions={<Button onClick={openCreate} disabled={!canCreate} title={!canCreate ? summary.data ? blockedReasonText(summary.data.state) : "正在读取平台状态" : undefined}><Plus aria-hidden />创建线路</Button>}
      />

      {items.length ? <div className="mb-4 grid grid-cols-3 gap-2 rounded-xl border bg-card p-3 sm:gap-4 sm:p-4"><div><p className="field-label">线路</p><p className="mt-1 text-xl font-semibold tabular-nums">{items.length}</p></div><div><p className="field-label">承载转发</p><p className="mt-1 text-xl font-semibold tabular-nums">{totals.forwards}</p></div><div><p className="field-label">可用端口</p><p className="mt-1 text-xl font-semibold tabular-nums">{totals.available}</p></div></div> : null}

      <Card>
        {lines.isPending || nodes.isPending || tenants.isPending ? <div className="space-y-2 p-4" aria-busy="true">{Array.from({ length: 4 }).map((_, index) => <Skeleton key={index} className="h-14" />)}</div> : lines.isError ? <div className="p-4"><ErrorState error={lines.error} onRetry={() => lines.refetch()} /></div> : items.length === 0 ? <div className="p-4"><EmptyState icon={Cable} title="还没有线路" description="先接入并配置节点，再定义客户端访问地址、节点接收地址和端口范围。" action={<Button size="sm" onClick={openCreate} disabled={!canCreate}><Plus aria-hidden />创建第一条线路</Button>} /></div> : (
          <Table className="responsive-card-table min-w-[900px] table-fixed">
            <TableHeader><TableRow><TableHead className="w-[18%]">线路</TableHead><TableHead className="w-[17%]">客户端访问地址</TableHead><TableHead className="w-[17%]">节点接收地址</TableHead><TableHead className="w-[13%]">端口容量</TableHead><TableHead className="w-[14%]">租户授权</TableHead><TableHead className="w-[17%]">状态</TableHead><TableHead className="w-[4%]"><span className="sr-only">操作</span></TableHead></TableRow></TableHeader>
            <TableBody>{items.map((line) => {
              const canEdit = hasAllowedAction(line, "edit");
              const canDelete = hasAllowedAction(line, "delete");
              const reason = blockedReasonText(line);
              return <TableRow key={line.id}>
                <TableCell data-label="线路" data-card-primary="true"><button type="button" className="text-left font-medium hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => { setEditing(line); setFormOpen(true); }}>{line.name}</button><div className="mt-1 flex items-center gap-1.5"><Badge variant="outline">{line.type === "relay" ? "中转" : "直连"}</Badge><span className="technical-value truncate text-xs" title={line.id}>{line.id}</span></div></TableCell>
                <TableCell data-label="客户端访问地址"><span className="technical-value break-all">{line.access_host}</span><p className="mt-1 text-xs text-muted-foreground">用户连接这里</p></TableCell>
                <TableCell data-label="节点接收地址"><span className="technical-value break-all">{line.bind_address ?? "—"}</span><p className="mt-1 truncate text-xs text-muted-foreground" title={line.ingress_node_id}>{line.ingress_node_id}</p></TableCell>
                <TableCell data-label="端口容量"><p className="font-medium tabular-nums">{line.forwards_count} 条转发</p><p className="mt-1 text-xs tabular-nums text-muted-foreground">{line.ports_available} 可用 / {line.ports_used} 占用</p>{line.ports_used > line.forwards_count ? <p className="mt-1 text-[11px] text-muted-foreground">占用含后台清理保留</p> : null}</TableCell>
                <TableCell data-label="租户授权" className="text-sm">{line.tenant_ids?.length ? line.tenant_ids.slice(0, 2).map((id) => tenantNames.get(id) ?? id).join("、") : <span className="text-muted-foreground">未分配</span>}{(line.tenant_ids?.length ?? 0) > 2 ? <span className="text-muted-foreground"> 等 {line.tenant_ids?.length} 个</span> : null}</TableCell>
                <TableCell data-label="状态"><ResourceStateBadges state={line} /></TableCell>
                <TableCell data-card-actions="true"><DropdownMenu><DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label={`管理线路 ${line.name}`}><MoreHorizontal aria-hidden /></Button></DropdownMenuTrigger><DropdownMenuContent align="end"><DropdownMenuItem disabled={!canEdit} title={!canEdit ? reason : undefined} onClick={() => { setEditing(line); setFormOpen(true); }}><Pencil aria-hidden />编辑线路</DropdownMenuItem><DropdownMenuSeparator /><DropdownMenuItem className="text-destructive focus:text-destructive" disabled={!canDelete} title={!canDelete ? reason : undefined} onClick={() => setDeleting(line)}><Trash2 aria-hidden />删除线路{!canDelete && line.forwards_count ? `（${line.forwards_count} 条转发）` : ""}</DropdownMenuItem></DropdownMenuContent></DropdownMenu></TableCell>
              </TableRow>;
            })}</TableBody>
          </Table>
        )}
      </Card>

      <LineFormDialog open={formOpen} onOpenChange={setFormOpen} line={editing} nodes={nodes.data ?? []} tenants={tenants.data ?? []} connections={connections.data ?? []} />
      <ConfirmDialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)} title={`删除线路「${deleting?.name ?? ""}」？`} description={deleting ? `当前精确依赖：${deleting.forwards_count} 条转发，${deleting.ports_used} 个端口占用。只有后端允许删除时才会提交。` : ""} confirmLabel="删除线路" loading={remove.isPending} onConfirm={async () => { if (!deleting) return; try { await remove.mutateAsync({ id: deleting.id, resourceVersion: deleting.resource_version }); setDeleting(null); } catch { /* API error is reported by the mutation. */ } }} />
    </div>
  );
}

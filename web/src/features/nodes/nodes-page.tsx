import { Cable, Plus, Server } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link } from "react-router";

import { DataTablePagination } from "@/components/shared/data-table-pagination";
import { EmptyState } from "@/components/shared/empty-state";
import { ErrorState } from "@/components/shared/error-state";
import { PageHeader } from "@/components/shared/page-header";
import { ResourceStateBadges } from "@/components/shared/resource-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getSystemStatus } from "@/lib/api/system";
import type { L4WayNode } from "@/lib/api/types";
import { formatRelative } from "@/lib/utils";
import { FabricConnectionsCard } from "./fabric-connections-card";
import { useNodeOptions, useNodes } from "./hooks";
import { InstallCommandDialog } from "./install-command-dialog";
import { NodeDetailSheet } from "./node-detail-sheet";

export function NodesPage() {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const nodes = useNodes({ page, page_size: pageSize });
  const nodeOptions = useNodeOptions();
  const system = useQuery({ queryKey: ["system", "status"], queryFn: getSystemStatus });
  const [detail, setDetail] = useState<L4WayNode | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const items = nodes.data?.items ?? [];
  const currentDetail = detail ? items.find((node) => node.id === detail.id) ?? detail : null;
  const counts = useMemo(() => ({ online: items.filter((node) => node.node_status === "online").length, needsConfig: items.filter((node) => node.desired_status === "needs_configuration" || node.desired_status === "needs_bind_address").length, upgrade: items.filter((node) => node.operation_status === "upgrade_required").length }), [items]);
  const installReady = system.data?.node_install_configured !== false;

  return (
    <div>
      <PageHeader title="节点" description="节点只表示安装 L4Way Agent 的 Linux 机器；线路与业务转发在各自页面管理。" actions={<Button onClick={() => setAddOpen(true)} disabled={!installReady} title={!installReady ? "Controller 尚未配置节点接入地址" : undefined}><Plus aria-hidden />添加节点</Button>} />

      {items.length ? <div className="mb-4 grid grid-cols-3 gap-2 rounded-xl border bg-card p-3 sm:gap-4 sm:p-4"><div><p className="field-label">当前页在线</p><p className="mt-1 text-xl font-semibold tabular-nums">{counts.online}</p></div><div><p className="field-label">当前页待配置</p><p className="mt-1 text-xl font-semibold tabular-nums">{counts.needsConfig}</p></div><div><p className="field-label">当前页需升级</p><p className="mt-1 text-xl font-semibold tabular-nums">{counts.upgrade}</p></div></div> : null}

      {counts.needsConfig ? <Card className="mb-4 flex flex-wrap items-center justify-between gap-3 border-warning/30 bg-warning/5 p-4"><div><p className="text-sm font-semibold">{counts.needsConfig} 台节点需要完成基础配置</p><p className="mt-1 text-sm leading-6 text-muted-foreground">选择 Agent 观测到的节点接收地址即可；入口/出口角色、故障域和容量默认放在高级设置。</p></div><Button variant="outline" onClick={() => setDetail(items.find((node) => node.desired_status === "needs_configuration" || node.desired_status === "needs_bind_address") ?? null)}>继续配置</Button></Card> : null}

      <Card>
        {nodes.isPending ? <div className="space-y-2 p-4" aria-busy="true">{Array.from({ length: 4 }).map((_, index) => <Skeleton key={index} className="h-14" />)}</div> : nodes.isError ? <div className="p-4"><ErrorState error={nodes.error} onRetry={() => nodes.refetch()} /></div> : items.length === 0 ? <div className="p-4"><EmptyState icon={Server} title="还没有节点" description="生成默认折叠的一次性安装命令，在 Linux 主机上接入第一台 Agent。" action={<Button size="sm" onClick={() => setAddOpen(true)} disabled={!installReady}><Plus aria-hidden />添加第一台节点</Button>} /></div> : <>
          <Table className="responsive-card-table min-w-[860px] table-fixed">
            <TableHeader><TableRow><TableHead className="w-[19%]">节点</TableHead><TableHead className="w-[13%]">Agent</TableHead><TableHead className="w-[25%]">状态</TableHead><TableHead className="w-[17%]">节点接收地址</TableHead><TableHead className="w-[13%]">业务引用</TableHead><TableHead className="w-[13%]">最后在线</TableHead></TableRow></TableHeader>
            <TableBody>{items.map((node) => <TableRow key={node.id} className="cursor-pointer" tabIndex={0} aria-label={`查看节点 ${node.id} 详情`} onClick={() => setDetail(node)} onKeyDown={(event) => event.key === "Enter" && setDetail(node)}>
              <TableCell data-label="节点" data-card-primary="true"><div className="technical-value break-all font-medium">{node.id}</div><div className="mt-1 flex flex-wrap gap-1">{node.configured ? <Badge variant="outline">已配置</Badge> : <Badge variant="warning">待配置</Badge>}{node.allow_new_work ? <Badge variant="secondary">接收新业务</Badge> : <Badge variant="secondary">仅现有业务</Badge>}</div></TableCell>
              <TableCell data-label="Agent"><span className="technical-value text-xs">{node.agent_version ?? "尚未安装"}</span>{!node.schema_compatible && node.agent_version ? <p className="mt-1 text-xs text-destructive">需要升级</p> : null}</TableCell>
              <TableCell data-label="状态"><ResourceStateBadges state={node} /></TableCell>
              <TableCell data-label="节点接收地址"><p className="technical-value truncate text-xs" title={node.listen_ips.join(", ")}>{node.listen_ips[0] ?? "未选择"}</p>{node.listen_ips.length > 1 ? <p className="mt-1 text-xs text-muted-foreground">另有 {node.listen_ips.length - 1} 个</p> : null}</TableCell>
              <TableCell data-label="业务引用"><p className="tabular-nums">{node.lines_count} 条线路</p><p className="mt-1 text-xs tabular-nums text-muted-foreground">{node.forwards_count} 条转发</p></TableCell>
              <TableCell data-label="最后在线" className="text-sm text-muted-foreground">{formatRelative(node.last_seen_at)}</TableCell>
            </TableRow>)}</TableBody>
          </Table>
          <div className="border-t px-3"><DataTablePagination page={nodes.data.page} pageSize={nodes.data.page_size} total={nodes.data.total} onPageChange={setPage} pageSizeOptions={[10, 20, 50, 100]} onPageSizeChange={(next) => { setPageSize(next); setPage(1); }} /></div>
        </>}
      </Card>

      <details className="advanced-panel mt-5"><summary><span className="flex items-center gap-2"><Cable className="size-4" aria-hidden />节点连接</span><span className="text-xs text-muted-foreground">高级功能 · 仅中转线路需要</span></summary><div className="mt-4"><p className="mb-3 text-sm leading-6 text-muted-foreground">直连线路完全不需要节点连接。只有流量必须经过第二台 L4Way 节点时，才在这里建立两台节点间的加密连接。</p><FabricConnectionsCard nodes={nodeOptions.data ?? items} /></div></details>

      {items.some((node) => node.configured && node.node_status === "online") ? <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-muted/20 p-4"><div><p className="text-sm font-medium">节点准备好后，下一步创建线路</p><p className="mt-1 text-xs leading-5 text-muted-foreground">在线路中分别填写客户端访问地址与节点接收地址。</p></div><Button asChild variant="outline"><Link to="/lines">前往线路</Link></Button></div> : null}

      <NodeDetailSheet node={currentDetail} open={detail !== null} onOpenChange={(open) => !open && setDetail(null)} isOwner />
      <InstallCommandDialog open={addOpen} onOpenChange={setAddOpen} />
    </div>
  );
}

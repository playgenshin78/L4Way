import { Plus, Server } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";

import { EmptyState } from "@/components/shared/empty-state";
import { ErrorState } from "@/components/shared/error-state";
import { PageHeader } from "@/components/shared/page-header";
import { DataTablePagination } from "@/components/shared/data-table-pagination";
import { NodeStatusBadge } from "@/components/shared/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useMe } from "@/features/auth/hooks";
import { useLines } from "@/features/tunnels/hooks";
import type { L4WayNode } from "@/lib/api/types";
import { useOnline } from "@/lib/hooks/use-online";
import { formatRelative } from "@/lib/utils";
import { useNodes } from "./hooks";
import { FabricConnectionsCard } from "./fabric-connections-card";
import { InstallCommandDialog } from "./install-command-dialog";
import { NodeDetailSheet } from "./node-detail-sheet";

function SyncBadge({ node }: { node: L4WayNode }) {
  if (node.status === "pending") return <span className="text-xs text-muted-foreground">—</span>;
  if (node.status === "needs_configuration") return <span className="text-xs font-medium text-warning">等待配置</span>;
  if (node.desired_generation > node.applied_generation) {
    return <span className="text-xs font-medium text-warning">等待节点确认</span>;
  }
  return <span className="text-xs text-muted-foreground">已同步</span>;
}

export function NodesPage() {
  const { data: me } = useMe();
  const isOwner = me?.account.role === "owner";
  const online = useOnline();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const nodes = useNodes({ page, page_size: pageSize });
  const lines = useLines(Boolean(isOwner));
  const [detail, setDetail] = useState<L4WayNode | null>(null);
  const [addOpen, setAddOpen] = useState(false);

  const items = nodes.data?.items ?? [];

  const currentDetail = detail ? (items.find((node) => node.id === detail.id) ?? detail) : null;

  return (
    <div>
      <PageHeader
        title="节点"
        description={isOwner ? "接入、配置并维护 Linux 转发节点" : "查看分配给你的节点"}
        actions={
          isOwner ? (
            <Button onClick={() => setAddOpen(true)} disabled={!online}>
              <Plus aria-hidden />
              添加节点
            </Button>
          ) : undefined
        }
      />

      {isOwner && items.some((node) => node.status === "online") && !lines.isPending && (lines.data?.length ?? 0) === 0 ? (
        <Card className="mb-4 flex flex-wrap items-center justify-between gap-3 border-primary/25 bg-primary/5 p-4">
          <div>
            <p className="text-sm font-medium">节点已接入</p>
            <p className="mt-1 text-sm text-muted-foreground">下一步：创建线路。请按服务器实际情况选择入口 IP 和端口范围。</p>
          </div>
          <Button asChild disabled={!online}>
            <Link to="/lines">创建线路</Link>
          </Button>
        </Card>
      ) : null}

      {isOwner && items.some((node) => node.status === "needs_configuration") ? (
        <Card className="mb-4 flex flex-wrap items-center justify-between gap-3 border-warning/30 bg-warning/5 p-4">
          <div>
            <p className="text-sm font-medium">有已接入但尚未配置的节点</p>
            <p className="mt-1 text-sm text-muted-foreground">先选择节点角色、可监听公网 IP 和容量；未配置节点不会出现在创建线路的下拉框中。</p>
          </div>
          <Button
            variant="outline"
            onClick={() => setDetail(items.find((node) => node.status === "needs_configuration") ?? null)}
          >
            完成配置
          </Button>
        </Card>
      ) : null}

      {isOwner ? <FabricConnectionsCard nodes={items} online={online} /> : null}

      <Card>
        {nodes.isPending ? (
          <div className="space-y-2 p-4" aria-busy="true" aria-label="加载中">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-12 w-full" />
            ))}
          </div>
        ) : nodes.isError ? (
          <div className="p-4">
            <ErrorState error={nodes.error} onRetry={() => nodes.refetch()} />
          </div>
        ) : items.length === 0 ? (
          <div className="p-4">
            <EmptyState
              icon={Server}
              title={isOwner ? "还没有节点" : "还没有分配节点"}
              description={isOwner ? "生成一次性安装命令，接入第一台 Linux 主机" : "请联系管理员分配可用节点"}
              action={
                isOwner ? (
                  <Button size="sm" onClick={() => setAddOpen(true)} disabled={!online}>
                    <Plus aria-hidden />
                    添加节点
                  </Button>
                ) : undefined
              }
            />
          </div>
        ) : (
          <>
            <Table className="responsive-card-table min-w-[820px]">
              <TableHeader>
                <TableRow>
                  <TableHead>节点名称</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>节点程序版本</TableHead>
                  <TableHead className="text-right">目标配置</TableHead>
                  <TableHead className="text-right">当前配置</TableHead>
                  <TableHead>同步</TableHead>
                  <TableHead>最后在线时间</TableHead>
                  <TableHead className="text-right">转发</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((n) => (
                  <TableRow
                    key={n.id}
                    className="cursor-pointer"
                    onClick={() => setDetail(n)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") setDetail(n);
                    }}
                    tabIndex={0}
                    aria-label={`查看节点 ${n.id} 详情`}
                  >
                    <TableCell data-label="节点" data-card-primary="true">
                      <div className="break-all font-mono text-[13px] font-medium" title={n.id}>{n.id}</div>
                      <div className="mt-0.5 flex flex-wrap gap-1">
                        {n.roles.map((role) => (
                          <Badge key={role} variant="outline" className="px-1.5 text-[11px] leading-4">
                            {role === "ingress" ? "入口" : "出口"}
                          </Badge>
                        ))}
                        {n.labels.map((l) => (
                          <Badge key={l} variant="secondary" className="px-1.5 text-[11px] leading-4">
                            {l}
                          </Badge>
                        ))}
                      </div>
                    </TableCell>
                    <TableCell data-label="状态">
                      <NodeStatusBadge status={n.status} />
                    </TableCell>
                    <TableCell data-label="节点程序版本" className="font-mono text-xs">{n.agent_version ?? "—"}</TableCell>
                    <TableCell data-label="目标配置" className="text-right tabular-nums">{n.desired_generation}</TableCell>
                    <TableCell data-label="当前配置" className="text-right tabular-nums">{n.applied_generation}</TableCell>
                    <TableCell data-label="同步">
                      <SyncBadge node={n} />
                    </TableCell>
                    <TableCell data-label="最后在线" className="text-xs text-muted-foreground">{formatRelative(n.last_seen_at)}</TableCell>
                    <TableCell data-label="转发数" className="text-right tabular-nums">{n.forwards_count}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <div className="border-t px-3">
              <DataTablePagination
                page={nodes.data.page}
                pageSize={nodes.data.page_size}
                total={nodes.data.total}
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

      <NodeDetailSheet
        node={currentDetail}
        open={detail !== null}
        onOpenChange={(o) => !o && setDetail(null)}
        isOwner={isOwner}
      />
      {isOwner ? <InstallCommandDialog open={addOpen} onOpenChange={setAddOpen} /> : null}
    </div>
  );
}

import { Cable, ChevronRight, Plus, Server } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link } from "react-router";

import { ActionGuard } from "@/components/shared/action-guard";
import { Callout } from "@/components/shared/callout";
import { ClickableTableRow, DataTable, RowOpenButton } from "@/components/shared/data-table";
import { DataTablePagination } from "@/components/shared/data-table-pagination";
import { PageBody } from "@/components/shared/layout";
import { PageHeader } from "@/components/shared/page-header";
import { StatusSummary } from "@/components/shared/resource-state";
import { StatBar, StatBarItem } from "@/components/shared/stat";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
  const counts = useMemo(
    () => ({
      online: items.filter((node) => node.node_status === "online").length,
      needsConfig: items.filter((node) => node.desired_status === "needs_configuration" || node.desired_status === "needs_bind_address").length,
      upgrade: items.filter((node) => node.operation_status === "upgrade_required").length,
    }),
    [items],
  );
  const installReady = system.data?.node_install_configured !== false;
  const nextUnconfigured = items.find((node) => node.desired_status === "needs_configuration" || node.desired_status === "needs_bind_address");

  const addButton = (
    <ActionGuard
      disabled={!installReady}
      disabledReason="Controller 尚未配置节点接入地址，暂时无法生成安装命令。请检查 Controller 的节点接入配置。"
    >
      <Button onClick={() => setAddOpen(true)}>
        <Plus aria-hidden />
        添加节点
      </Button>
    </ActionGuard>
  );

  return (
    <PageBody>
      <PageHeader
        title="节点"
        description="节点只表示安装 L4Way Agent 的 Linux 机器；线路与业务转发在各自页面管理。"
        actions={addButton}
      />

      {items.length ? (
        <StatBar>
          <StatBarItem label="当前页在线" value={counts.online} />
          <StatBarItem label="当前页待配置" value={counts.needsConfig} tone={counts.needsConfig ? "warn" : "default"} />
          <StatBarItem label="当前页需升级" value={counts.upgrade} tone={counts.upgrade ? "danger" : "default"} />
        </StatBar>
      ) : null}

      {counts.needsConfig ? (
        <Callout
          tone="warn"
          title={`${counts.needsConfig} 台节点需要完成基础配置`}
          action={
            <Button variant="outline" size="sm" onClick={() => setDetail(nextUnconfigured ?? null)}>
              继续配置
            </Button>
          }
        >
          选择 Agent 观测到的节点接收地址即可；入口/出口角色、故障域和容量默认放在高级设置。
        </Callout>
      ) : null}

      <DataTable
        query={nodes}
        isEmpty={items.length === 0}
        skeletonRows={4}
        empty={{
          icon: Server,
          title: "还没有节点",
          description: "生成默认折叠的一次性安装命令，在 Linux 主机上接入第一台 Agent。",
          action: (
            <ActionGuard
              disabled={!installReady}
              disabledReason="Controller 尚未配置节点接入地址，暂时无法生成安装命令。请检查 Controller 的节点接入配置。"
            >
              <Button size="sm" onClick={() => setAddOpen(true)}>
                <Plus aria-hidden />
                添加第一台节点
              </Button>
            </ActionGuard>
          ),
        }}
        pagination={
          nodes.data ? (
            <DataTablePagination
              page={nodes.data.page}
              pageSize={nodes.data.page_size}
              total={nodes.data.total}
              onPageChange={setPage}
              pageSizeOptions={[10, 20, 50, 100]}
              onPageSizeChange={(next) => {
                setPageSize(next);
                setPage(1);
              }}
            />
          ) : null
        }
      >
        <Table className="responsive-card-table min-w-[56rem] table-fixed">
          <TableHeader>
            <TableRow>
              <TableHead className="w-[22%]">节点</TableHead>
              <TableHead className="w-[13%]">Agent</TableHead>
              <TableHead className="w-[21%]">状态</TableHead>
              <TableHead className="w-[17%]">节点接收地址</TableHead>
              <TableHead className="w-[14%]">业务引用</TableHead>
              <TableHead className="w-[13%]">最后在线</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((node) => (
              <ClickableTableRow key={node.id} onOpen={() => setDetail(node)} label={`查看节点 ${node.id}`}>
                <TableCell data-label="节点" data-card-primary="true">
                  <RowOpenButton onOpen={() => setDetail(node)} label={`查看节点 ${node.id} 详情`} className="technical-value break-all font-medium">
                    {node.id}
                  </RowOpenButton>
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {node.configured ? <Badge variant="outline">已配置</Badge> : <Badge variant="warning">待配置</Badge>}
                    <Badge variant="secondary">{node.allow_new_work ? "接收新业务" : "仅现有业务"}</Badge>
                  </div>
                </TableCell>

                <TableCell data-label="Agent">
                  <span className="technical-value">{node.agent_version ?? "尚未安装"}</span>
                  {!node.schema_compatible && node.agent_version ? (
                    <p className="mt-1 text-label normal-case text-danger-ink">需要升级</p>
                  ) : null}
                </TableCell>

                <TableCell data-label="状态">
                  <StatusSummary state={node} />
                </TableCell>

                <TableCell data-label="节点接收地址">
                  <p className="technical-value truncate" title={node.listen_ips.join(", ")}>
                    {node.listen_ips[0] ?? "未选择"}
                  </p>
                  {node.listen_ips.length > 1 ? (
                    <p className="mt-1 text-label normal-case text-muted-foreground">另有 {node.listen_ips.length - 1} 个</p>
                  ) : null}
                </TableCell>

                <TableCell data-label="业务引用">
                  <p className="text-body-sm tabular-nums">{node.lines_count} 条线路</p>
                  <p className="mt-1 text-label normal-case tabular-nums text-muted-foreground">{node.forwards_count} 条转发</p>
                </TableCell>

                <TableCell data-label="最后在线" className="text-body-sm text-muted-foreground">
                  {formatRelative(node.last_seen_at)}
                </TableCell>
              </ClickableTableRow>
            ))}
          </TableBody>
        </Table>
      </DataTable>

      <details className="advanced-panel">
        <summary>
          <span className="flex items-center gap-2">
            <Cable className="size-4" aria-hidden />
            节点连接
          </span>
          <span className="text-label normal-case text-muted-foreground">高级功能 · 仅中转线路需要</span>
        </summary>
        <div className="mt-card">
          <p className="mb-field text-body-sm text-muted-foreground">
            直连线路完全不需要节点连接。只有流量必须经过第二台 L4Way 节点时，才在这里建立两台节点间的加密连接。
          </p>
          <FabricConnectionsCard nodes={nodeOptions.data ?? items} />
        </div>
      </details>

      {items.some((node) => node.configured && node.node_status === "online") ? (
        <Callout
          tone="info"
          title="节点准备好后，下一步创建线路"
          action={
            <Button asChild variant="outline" size="sm">
              <Link to="/lines">
                前往线路
                <ChevronRight aria-hidden />
              </Link>
            </Button>
          }
        >
          在线路中分别填写客户端访问地址与节点接收地址。
        </Callout>
      ) : null}

      <NodeDetailSheet node={currentDetail} open={detail !== null} onOpenChange={(open) => !open && setDetail(null)} isOwner />
      <InstallCommandDialog open={addOpen} onOpenChange={setAddOpen} />
    </PageBody>
  );
}

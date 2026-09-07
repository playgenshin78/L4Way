import { Cable, ChevronRight, Plus, Search, Server } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link } from "react-router";

import { ActionGuard } from "@/components/shared/action-guard";
import { Callout } from "@/components/shared/callout";
import { DataTablePagination } from "@/components/shared/data-table-pagination";
import { EmptyState } from "@/components/shared/empty-state";
import { ErrorState } from "@/components/shared/error-state";
import { PageBody } from "@/components/shared/layout";
import { PageHeader } from "@/components/shared/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useLines } from "@/features/tunnels/hooks";
import { getSystemStatus } from "@/lib/api/system";
import { useDebouncedValue } from "@/lib/hooks/use-debounce";
import { FabricConnectionsCard } from "./fabric-connections-card";
import { useNodeOptions } from "./hooks";
import { InstallCommandDialog } from "./install-command-dialog";
import { NodeCard } from "./node-card";

export function NodesPage() {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(12);
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search, 300);
  const nodeOptions = useNodeOptions();
  const nodes = nodeOptions;
  const system = useQuery({ queryKey: ["system", "status"], queryFn: getSystemStatus });
  const lines = useLines();
  const [addOpen, setAddOpen] = useState(false);

  const all = nodes.data ?? [];
  const filtered = useMemo(
    () =>
      debouncedSearch
        ? all.filter((node) => node.id.toLowerCase().includes(debouncedSearch.trim().toLowerCase()) || node.listen_ips.some((ip) => ip.includes(debouncedSearch.trim())))
        : all,
    [all, debouncedSearch],
  );
  const visiblePage = Math.min(page, Math.max(1, Math.ceil(filtered.length / pageSize)));
  const items = filtered.slice((visiblePage - 1) * pageSize, visiblePage * pageSize);
  const needsUpgrade = all.filter((node) => node.operation_status === "upgrade_required").length;
  const linesCount = lines.data?.length ?? 0;
  const installReady = system.data?.node_install_configured !== false;

  const addButton = (
    <ActionGuard
      disabled={!installReady}
      disabledReason="Controller 尚未配置节点接入地址，暂时无法生成安装命令。请检查 Controller 的节点接入配置。"
    >
      <Button onClick={() => setAddOpen(true)}>
        <Plus aria-hidden />
        接入节点
      </Button>
    </ActionGuard>
  );

  return (
    <PageBody>
      <PageHeader title="节点" actions={addButton} query={nodes} />

      {needsUpgrade ? (
        <Callout
          tone="warn"
          title={`${needsUpgrade} 台机器上的 Agent 需要升级`}
          action={
            <Button asChild variant="outline" size="sm">
              <Link to="/operations">查看操作记录</Link>
            </Button>
          }
        />
      ) : null}

      {nodes.isPending ? (
        <div className="grid gap-card lg:grid-cols-2">
          {Array.from({ length: 4 }).map((_, index) => (
            <Skeleton key={index} className="h-[13rem]" />
          ))}
        </div>
      ) : nodes.isError && !nodes.data ? (
        <ErrorState error={nodes.error} onRetry={() => nodes.refetch()} />
      ) : all.length === 0 ? (
        <Card className="p-card">
          <EmptyState
            icon={Server}
            title="还没有节点"
            description="生成一条一次性安装命令，在 Linux 机器上执行即可接入。"
            action={
              <Button size="sm" onClick={() => setAddOpen(true)} disabled={!installReady}>
                <Plus aria-hidden />
                接入第一台机器
              </Button>
            }
          />
        </Card>
      ) : (
        <>
          <div className="relative max-w-sm">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              value={search}
              onChange={(event) => { setSearch(event.target.value); setPage(1); }}
              placeholder="搜索机器名或地址…"
              className="pl-8"
              aria-label="搜索节点"
            />
          </div>

          {items.length ? (
            /* 一台机器一张卡：表格把机器压成一行时，几个状态挤在窄列里必然折行 */
            <div className="grid gap-card lg:grid-cols-2">
              {items.map((node) => (
                <NodeCard key={node.id} node={node} />
              ))}
            </div>
          ) : (
            <Card className="p-card">
              <EmptyState icon={Server} title="没有匹配的机器" description="已搜索全部节点。" action={<Button variant="outline" size="sm" onClick={() => { setSearch(""); setPage(1); }}>清除搜索</Button>} />
            </Card>
          )}

          {filtered.length > pageSize ? (
            <Card className="px-3">
              <DataTablePagination
                page={visiblePage}
                pageSize={pageSize}
                total={filtered.length}
                onPageChange={setPage}
                pageSizeOptions={[12, 24, 48]}
                onPageSizeChange={(next) => {
                  setPageSize(next);
                  setPage(1);
                }}
              />
            </Card>
          ) : null}
        </>
      )}

      <details className="advanced-panel">
        <summary>
          <span className="flex items-center gap-2">
            <Cable className="size-4" aria-hidden />
            节点连接
          </span>
          <span className="text-label normal-case text-muted-foreground">只有中转线路需要</span>
        </summary>
        {/* details 自己已经是一个有边框的面板，里面再套一层卡就是两层框 */}
        <div className="mt-card">
          <FabricConnectionsCard nodes={nodeOptions.data ?? all} className="border-0 bg-transparent shadow-none" />
        </div>
      </details>

      {/* 只有"机器好了但还没有线路"时才是下一步；线路建完这条就该消失 */}
      {linesCount === 0 && all.some((node) => node.configured && node.node_status === "online") ? (
        <Callout
          tone="info"
          title="机器准备好了，下一步创建线路"
          action={
            <Button asChild variant="outline" size="sm">
              <Link to="/lines">
                前往线路
                <ChevronRight aria-hidden />
              </Link>
            </Button>
          }
        />
      ) : null}

      <InstallCommandDialog open={addOpen} onOpenChange={setAddOpen} />
    </PageBody>
  );
}

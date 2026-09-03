import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import type { FabricConnection, L4WayNode } from "@/lib/api/types";
import { FabricConnectionDialog } from "./fabric-connection-dialog";
import { useDeleteFabricConnection, useFabricConnections } from "./fabric-hooks";

const transportLabels: Record<FabricConnection["transport"], string> = {
  wireguard: "加密连接（WireGuard）",
  direct_l3: "直连三层网络",
  gre: "GRE（可信网络）",
};

export function FabricConnectionsCard({ nodes, className }: { nodes: L4WayNode[]; className?: string }) {
  const connections = useFabricConnections();
  const remove = useDeleteFabricConnection();
  const [createOpen, setCreateOpen] = useState(false);
  const [deletingID, setDeletingID] = useState<string | null>(null);
  const current = connections.data?.find((connection) => connection.id === deletingID) ?? null;
  const eligibleNodeCount = nodes.filter((node) => node.node_status === "online" && node.configured && node.allow_new_work).length;

  return (
    /* mb-4 去掉：两个调用点外面都是发 gap 的容器，这里再加下边距就是双份 */
    <Card className={className}>
      {/*
       * 左边必须有东西。原来这一行只有右端一个「连接节点」按钮，
       * 卡片顶部整条是空的，看着像标题没加载出来。
       * 完整的说明由调用点承担（节点页的 <details>、详情页的 Callout），
       * 这里只给一个短标题把这一行坐实。
       */}
      <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
        <CardTitle className="text-body">已建立的连接</CardTitle>
        <Button size="sm" onClick={() => setCreateOpen(true)} disabled={eligibleNodeCount < 2}><Plus aria-hidden />连接节点</Button>
      </CardHeader>
      <CardContent>
        {connections.isPending ? <Skeleton className="h-12 w-full" /> : connections.isError ? (
          <p className="text-body-sm text-muted-foreground">节点连接暂时无法读取，请刷新后重试。</p>
        ) : connections.data?.length ? (
          <div className="divide-y overflow-hidden rounded-lg border">
            {connections.data.map((connection) => (
              <div key={connection.id} className="flex items-center justify-between gap-3 px-3 py-2.5 text-body">
                <div className="min-w-0">
                  <p className="font-medium"><span className="font-mono">{connection.first_node_id}</span> <span className="text-muted-foreground">↔</span> <span className="font-mono">{connection.second_node_id}</span></p>
                  <p className="mt-0.5 text-body-sm text-muted-foreground">{transportLabels[connection.transport]} · {connection.link_cidr} · MTU {connection.mtu}</p>
                </div>
                {connection.managed ? <Button variant="ghost" size="icon" className="shrink-0 text-danger-ink hover:text-danger-ink" aria-label={`删除 ${connection.first_node_id} 与 ${connection.second_node_id} 的节点连接`} disabled={remove.isPending} onClick={() => setDeletingID(connection.id)}><Trash2 aria-hidden /></Button> : <span className="shrink-0 text-body-sm text-muted-foreground">高级配置</span>}
              </div>
            ))}
          </div>
        ) : (
          <p className="text-body-sm text-muted-foreground">还没有节点连接。</p>
        )}
        {eligibleNodeCount < 2 ? <p className="mt-3 text-body-sm text-muted-foreground">需要至少两台在线、已配置且启用的节点，才能建立连接。</p> : null}
      </CardContent>
      <FabricConnectionDialog open={createOpen} onOpenChange={setCreateOpen} nodes={nodes} connections={connections.data ?? []} />
      <ConfirmDialog
        open={current !== null}
        onOpenChange={(open) => !open && setDeletingID(null)}
        title={`删除 ${current?.first_node_id ?? ""} ↔ ${current?.second_node_id ?? ""} 的节点连接？`}
        description="删除后，这两台节点之间不能再承载中转线路。已有中转线路会阻止删除。"
        confirmLabel="删除连接"
        loading={remove.isPending}
        onConfirm={async () => {
          if (!current) return;
          try {
            await remove.mutateAsync({ id: current.id, resourceVersion: current.resource_version });
            setDeletingID(null);
          } catch {
            // mutation 已显示可读错误。
          }
        }}
      />
    </Card>
  );
}

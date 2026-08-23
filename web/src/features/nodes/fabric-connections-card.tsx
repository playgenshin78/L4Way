import { Cable, Plus, Trash2 } from "lucide-react";
import { useState } from "react";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import type { FabricConnection, L4WayNode } from "@/lib/api/types";
import { FabricConnectionDialog } from "./fabric-connection-dialog";
import { useDeleteFabricConnection, useFabricConnections } from "./fabric-hooks";

const transportLabels: Record<FabricConnection["transport"], string> = {
  wireguard: "加密连接（WireGuard）",
  direct_l3: "直连三层网络",
  gre: "GRE（可信网络）",
};

export function FabricConnectionsCard({ nodes, online }: { nodes: L4WayNode[]; online: boolean }) {
  const connections = useFabricConnections();
  const remove = useDeleteFabricConnection();
  const [createOpen, setCreateOpen] = useState(false);
  const [deletingID, setDeletingID] = useState<string | null>(null);
  const current = connections.data?.find((connection) => connection.id === deletingID) ?? null;
  const eligibleNodeCount = nodes.filter((node) => node.status === "online" && node.configured && node.enabled).length;

  return (
    <Card className="mb-4">
      <CardHeader className="flex-row items-start justify-between space-y-0 gap-4 pb-3">
        <div>
          <CardTitle className="flex items-center gap-2 text-base"><Cable className="size-4 text-primary" aria-hidden />节点连接</CardTitle>
          <CardDescription className="mt-1">中转线路需要先在入口和出口节点之间建立加密节点连接。直连线路不需要此步骤。</CardDescription>
        </div>
        <Button size="sm" onClick={() => setCreateOpen(true)} disabled={!online || eligibleNodeCount < 2}><Plus aria-hidden />连接节点</Button>
      </CardHeader>
      <CardContent>
        {connections.isPending ? <Skeleton className="h-12 w-full" /> : connections.isError ? (
          <p className="text-sm text-muted-foreground">节点连接暂时无法读取，请刷新后重试。</p>
        ) : connections.data?.length ? (
          <div className="divide-y rounded-lg border">
            {connections.data.map((connection) => (
              <div key={connection.id} className="flex items-center justify-between gap-3 px-3 py-2.5 text-sm">
                <div className="min-w-0">
                  <p className="font-medium"><span className="font-mono">{connection.first_node_id}</span> <span className="text-muted-foreground">↔</span> <span className="font-mono">{connection.second_node_id}</span></p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{transportLabels[connection.transport]} · {connection.link_cidr} · MTU {connection.mtu}</p>
                </div>
                {connection.managed ? <Button variant="ghost" size="icon" className="shrink-0 text-destructive hover:text-destructive" aria-label={`删除 ${connection.first_node_id} 与 ${connection.second_node_id} 的节点连接`} disabled={!online || remove.isPending} onClick={() => setDeletingID(connection.id)}><Trash2 aria-hidden /></Button> : <span className="shrink-0 text-xs text-muted-foreground">高级配置</span>}
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm leading-6 text-muted-foreground">还没有节点连接。若只使用直连线路，可以跳过此步骤；需要中转时再连接对应两台节点。</p>
        )}
        {eligibleNodeCount < 2 ? <p className="mt-3 text-xs leading-5 text-muted-foreground">需要至少两台在线、已配置且启用的节点，才能建立连接。</p> : null}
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

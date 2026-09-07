import { AlertTriangle, RefreshCw, Settings2, ShieldOff, Trash2, Unplug } from "lucide-react";
import { useState } from "react";
import { useParams, useSearchParams } from "react-router";

import { useSetBreadcrumbTail } from "@/components/layout/breadcrumb-context";
import { ActionGuard, actionState, BlockedHint } from "@/components/shared/action-guard";
import { Callout } from "@/components/shared/callout";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { DescriptionItem, DescriptionList } from "@/components/shared/description-list";
import { ErrorState } from "@/components/shared/error-state";
import { PageBody } from "@/components/shared/layout";
import { PageHeader } from "@/components/shared/page-header";
import { ResourceStatePanel, StatusDot, nodeLabels, toneFor } from "@/components/shared/resource-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { L4WayNode } from "@/lib/api/types";
import { formatDateTime, formatRelative } from "@/lib/utils";
import { FabricConnectionsCard } from "./fabric-connections-card";
import { useDeletePendingNode, useNodeOptions, useNodes, useRevokeNode, useUninstallNode, useUpgradeNode } from "./hooks";
import { NodeConfigurationSheet } from "./node-configuration-sheet";
import { ProtocolPolicyEditor } from "./protocol-policy-editor";

/** 危险操作：一行说明 + 一个按钮，说明讲清后果 */
function DangerRow({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 border-t border-danger-line/50 px-card py-3.5 first:border-t-0 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="text-body font-medium">{title}</p>
        <p className="mt-0.5 text-body-sm text-muted-foreground">{description}</p>
      </div>
      <div className="shrink-0">{action}</div>
    </div>
  );
}

export function NodeDetailPage() {
  const { id = "" } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const nodes = useNodes({ page: 1, page_size: 100 });
  const nodeOptions = useNodeOptions();
  const node: L4WayNode | undefined = nodes.data?.items.find((item) => item.id === id);

  const [configurationOpen, setConfigurationOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmUpgrade, setConfirmUpgrade] = useState(false);
  const [confirmUninstall, setConfirmUninstall] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const deleteNode = useDeletePendingNode();
  const upgrade = useUpgradeNode();
  const uninstall = useUninstallNode();
  const revoke = useRevokeNode();

  useSetBreadcrumbTail(node?.id);

  const uninstallState = actionState(node, "uninstall");
  const deletePending = actionState(node, "delete_pending");
  const deletePlain = actionState(node, "delete");

  if (nodes.isPending) {
    return (
      <PageBody>
        <Skeleton className="h-9 w-56" />
        <Skeleton className="h-10 w-80" />
        <Skeleton className="h-72" />
      </PageBody>
    );
  }
  if (nodes.isError && !nodes.data) {
    return (
      <PageBody>
        <ErrorState error={nodes.error} onRetry={() => nodes.refetch()} />
      </PageBody>
    );
  }
  if (!node) {
    return (
      <PageBody>
        <PageHeader title={id} />
        <Callout tone="warn" title="找不到这台机器">它可能已经被卸载或吊销。</Callout>
      </PageBody>
    );
  }

  const canDeletePending = deletePending.allowed || deletePlain.allowed;
  const revoked = node.node_status === "revoked";
  const tab = searchParams.get("tab") ?? "overview";
  const setTab = (next: string) => {
    const params = new URLSearchParams(searchParams);
    if (next === "overview") params.delete("tab");
    else params.set("tab", next);
    setSearchParams(params, { replace: true });
  };
  // 期望与已应用的配置版本相同 = 机器已经跟上；不同 = 还有改动没落地。
  // 只说结论，不把内部计数器摆出来。
  const configApplied = node.desired_generation === node.applied_generation;

  return (
    <PageBody>
      <PageHeader
        title={node.id}
        query={nodes}
        actions={
          <span className="flex items-center gap-2 text-body-sm text-muted-foreground">
            <StatusDot tone={toneFor(node.node_status)} />
            {nodeLabels[node.node_status] ?? node.node_status}
          </span>
        }
      />

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="overview">概览</TabsTrigger>
          <TabsTrigger value="config">配置</TabsTrigger>
          <TabsTrigger value="connections">节点连接</TabsTrigger>
          <TabsTrigger value="maintenance">维护</TabsTrigger>
        </TabsList>

        <TabsContent value="overview">
          <PageBody>
            <ResourceStatePanel state={node} />

            <div className="grid gap-card lg:grid-cols-2 lg:items-start">
              <Card>
                <CardHeader>
                  <CardTitle>机器与 Agent</CardTitle>
                </CardHeader>
                <CardContent className="pt-0">
                  <DescriptionList columns={1}>
                    <DescriptionItem term="Agent 版本" mono>{node.agent_version ?? "尚未接入"}</DescriptionItem>
                    <DescriptionItem term="最后通信">
                      <span title={node.last_seen_at ? formatDateTime(node.last_seen_at) : undefined}>
                        {formatRelative(node.last_seen_at)}
                      </span>
                    </DescriptionItem>
                    <DescriptionItem term="接入时间">{formatDateTime(node.created_at)}</DescriptionItem>
                    <DescriptionItem term="配置">{configApplied ? "已应用" : "有改动待应用"}</DescriptionItem>
                    <DescriptionItem term="承载">
                      {node.lines_count} 条线路 · {node.forwards_count} 条转发
                    </DescriptionItem>
                  </DescriptionList>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>Agent 观测到的地址</CardTitle>
                </CardHeader>
                <CardContent className="pt-0">
                  {node.observed_addresses.length ? (
                    <ul className="divide-y overflow-hidden rounded-lg border">
                      {node.observed_addresses.map((address) => (
                        <li
                          key={`${address.interface_name}-${address.address}`}
                          className="flex items-center justify-between gap-3 px-3 py-2.5"
                        >
                          <div className="min-w-0">
                            <span className="technical-value">{address.address}</span>
                            <p className="mt-0.5 text-label normal-case text-muted-foreground">
                              {address.interface_name || "未知网卡"}
                            </p>
                          </div>
                          <div className="flex shrink-0 flex-wrap justify-end gap-1">
                            {address.default_route ? <Badge variant="secondary">默认路由</Badge> : null}
                            {node.listen_ips.includes(address.address) ? <Badge variant="success">已选为监听</Badge> : null}
                            {node.line_bind_addresses.includes(address.address) ? <Badge>线路使用中</Badge> : null}
                          </div>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="rounded-lg border border-dashed p-card text-body-sm text-muted-foreground">
                      还没有收到这台机器上报的地址。
                    </p>
                  )}
                </CardContent>
              </Card>
            </div>
          </PageBody>
        </TabsContent>

        <TabsContent value="config">
          <PageBody>
            <Card>
              <CardHeader className="flex-row items-center justify-between">
                <CardTitle>基础配置</CardTitle>
                <ActionGuard resource={node} action="configure">
                  <Button variant="outline" size="sm" onClick={() => setConfigurationOpen(true)}>
                    <Settings2 aria-hidden />
                    {node.configured ? "编辑配置" : "完成配置"}
                  </Button>
                </ActionGuard>
              </CardHeader>
              <CardContent className="pt-0">
                <DescriptionList>
                  <DescriptionItem term="监听地址" mono>
                    {node.listen_ips.length ? node.listen_ips.join("、") : "未选择"}
                  </DescriptionItem>
                  <DescriptionItem term="机器角色">
                    {node.roles.map((role) => (role === "ingress" ? "接收流量" : "连接目标")).join("、") || "未配置"}
                  </DescriptionItem>
                  <DescriptionItem term="最大转发数" mono>{node.capacity.max_forwards || "未限制"}</DescriptionItem>
                  {/* 有真值才走等宽；"默认"是中文，塞进 mono 里字形立刻散架 */}
                  <DescriptionItem term="故障域" mono={Boolean(node.failure_domain)}>{node.failure_domain || "默认"}</DescriptionItem>
                </DescriptionList>
              </CardContent>
            </Card>

            {node.configured && !revoked ? (
              <Card>
                <CardContent className="p-card">
                  <ProtocolPolicyEditor node={node} />
                </CardContent>
              </Card>
            ) : null}
          </PageBody>
        </TabsContent>

        <TabsContent value="connections">
          <PageBody>
            <Callout tone="info" title="只有中转线路需要节点连接">
              流量要先经过一台机器再转到另一台时，才需要在两台机器之间建立加密连接。直连线路不需要。
            </Callout>
            <FabricConnectionsCard nodes={nodeOptions.data ?? []} />
          </PageBody>
        </TabsContent>

        <TabsContent value="maintenance">
          <PageBody>
            <Card>
              <CardHeader>
                <CardTitle>维护操作</CardTitle>
              </CardHeader>
              <CardContent className="pt-0">
                {/* 卡里不再套第二个框：一张卡就一条内容，外面那圈边是多余的 */}
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="text-body font-medium">在线升级 Agent</p>
                    <p className="mt-0.5 text-body-sm text-muted-foreground">
                      当前 {node.agent_version ?? "未接入"}。升级会重启 Agent，已经生效的转发通常不受影响。
                    </p>
                  </div>
                  <ActionGuard resource={node} action="upgrade">
                    <Button variant="outline" disabled={upgrade.isPending} onClick={() => setConfirmUpgrade(true)}>
                      <RefreshCw aria-hidden />
                      升级 Agent
                    </Button>
                  </ActionGuard>
                </div>
              </CardContent>
            </Card>

            {/*
             * overflow-hidden：内容区是整宽的分隔行，不裁剪的话最后一行的
             * 底色和分隔线会平着切过卡片的圆角，四个角看上去是被削掉的。
             * pb-2 也去掉——行自己带 py，CardHeader 之外不再另加一截底部留白。
             */}
            <Card className="overflow-hidden border-danger-line">
              <CardHeader className="pb-3">
                <CardTitle className="text-danger-ink">危险操作</CardTitle>
              </CardHeader>
              <CardContent className="p-0">
                {canDeletePending ? (
                  <DangerRow
                    title="删除待接入的机器"
                    description="这台机器还没接入。删除后那条安装命令失效，记录也会从列表移除。"
                    action={
                      <Button variant="destructive" disabled={deleteNode.isPending} onClick={() => setConfirmDelete(true)}>
                        <Trash2 aria-hidden />
                        删除
                      </Button>
                    }
                  />
                ) : null}

                {!revoked && !canDeletePending ? (
                  <>
                    <DangerRow
                      title="卸载 Agent"
                      description="机器会先清掉自己创建的转发规则、删除程序，然后身份被吊销。"
                      action={
                        <ActionGuard resource={node} action="uninstall">
                          <Button variant="destructive" disabled={uninstall.isPending} onClick={() => setConfirmUninstall(true)}>
                            <Unplug aria-hidden />
                            卸载
                          </Button>
                        </ActionGuard>
                      }
                    />
                    <DangerRow
                      title="吊销节点身份"
                      description="只让服务端从此拒绝它接入。那台机器上的程序和已生效的规则不会被远程清掉。"
                      action={
                        <ActionGuard resource={node} action="revoke">
                          <Button
                            variant="outline"
                            className="border-danger-line text-danger-ink hover:text-danger-ink"
                            disabled={revoke.isPending}
                            onClick={() => setConfirmRevoke(true)}
                          >
                            <ShieldOff aria-hidden />
                            吊销
                          </Button>
                        </ActionGuard>
                      }
                    />
                  </>
                ) : null}

                {!uninstallState.allowed && !revoked && !canDeletePending ? (
                  /* 和 DangerRow 同一套 px/py；BlockedHint 自带 mt-1，这里不再叠 pb */
                  <div className="border-t border-danger-line/50 px-card py-3.5">
                    <BlockedHint reason={uninstallState.reason} className="mt-0" />
                  </div>
                ) : null}

                {revoked ? (
                  <p className="px-card py-3.5 text-body-sm text-muted-foreground">
                    身份已吊销，这台机器不能再接入。它上面剩下的东西需要你自己上机清理。
                  </p>
                ) : null}
              </CardContent>
            </Card>
          </PageBody>
        </TabsContent>
      </Tabs>

      <NodeConfigurationSheet node={node} open={configurationOpen} onOpenChange={setConfigurationOpen} />
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`删除待接入的 ${node.id}？`}
        description="这台机器还没接入。删除后那条安装命令失效，记录从列表移除。"
        confirmLabel="删除"
        loading={deleteNode.isPending}
        onConfirm={async () => {
          try {
            await deleteNode.mutateAsync(node.id);
            setConfirmDelete(false);
          } catch {
            /* mutation reports error */
          }
        }}
      />
      <ConfirmDialog
        open={confirmUpgrade}
        onOpenChange={setConfirmUpgrade}
        title={`升级 ${node.id} 的 Agent？`}
        description="机器会下载、校验并重启 Agent。已经生效的转发通常不受影响，但界面会等它重新确认。"
        confirmLabel="提交升级请求"
        destructive={false}
        loading={upgrade.isPending}
        onConfirm={async () => {
          try {
            await upgrade.mutateAsync(node.id);
            setConfirmUpgrade(false);
          } catch {
            /* mutation reports error */
          }
        }}
      />
      <ConfirmDialog
        open={confirmUninstall}
        onOpenChange={setConfirmUninstall}
        title={`卸载 ${node.id} 的 Agent？`}
        description="机器会先清掉自己创建的转发规则、删除程序，然后身份被吊销。只有确认它不再承载任何转发时才能执行。"
        confirmLabel="确认卸载"
        loading={uninstall.isPending}
        onConfirm={async () => {
          try {
            await uninstall.mutateAsync(node.id);
            setConfirmUninstall(false);
          } catch {
            /* mutation reports error */
          }
        }}
      />
      <ConfirmDialog
        open={confirmRevoke}
        onOpenChange={setConfirmRevoke}
        title={`吊销 ${node.id} 的身份？`}
        description="这不是删除节点，只是让服务端从此拒绝它接入。那台机器上的程序、文件、连接记录和防火墙规则都不会被远程清掉，需要你自己上机处理。"
        confirmLabel="确认吊销"
        loading={revoke.isPending}
        onConfirm={async () => {
          try {
            await revoke.mutateAsync(node.id);
            setConfirmRevoke(false);
          } catch {
            /* mutation reports error */
          }
        }}
      />
      {node.operation_status === "upgrade_required" ? (
        <Callout tone="danger" icon={AlertTriangle}>
          这台机器上的 Agent 版本太旧，部分操作在升级前无法执行。
        </Callout>
      ) : null}
    </PageBody>
  );
}

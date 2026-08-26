import { Activity, RefreshCw, Settings2, ShieldOff, Trash2, Unplug } from "lucide-react";
import { useState } from "react";

import { ActionGuard, BlockedHint, actionState } from "@/components/shared/action-guard";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { DescriptionItem, DescriptionList } from "@/components/shared/description-list";
import { PageBody, Section } from "@/components/shared/layout";
import { ResourceStatePanel } from "@/components/shared/resource-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { L4WayNode } from "@/lib/api/types";
import { formatDateTime, formatRelative } from "@/lib/utils";
import { useDeletePendingNode, useRevokeNode, useUninstallNode, useUpgradeNode } from "./hooks";
import { NodeConfigurationDialog } from "./node-configuration-dialog";
import { ProtocolPolicyEditor } from "./protocol-policy-editor";

export function NodeDetailSheet({
  node,
  open,
  onOpenChange,
  isOwner,
}: {
  node: L4WayNode | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  isOwner: boolean;
}) {
  const [configurationOpen, setConfigurationOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmUpgrade, setConfirmUpgrade] = useState(false);
  const [confirmUninstall, setConfirmUninstall] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const deleteNode = useDeletePendingNode();
  const upgrade = useUpgradeNode();
  const uninstall = useUninstallNode();
  const revoke = useRevokeNode();

  const uninstallState = actionState(node, "uninstall");
  const deletePending = actionState(node, "delete_pending");
  const deletePlain = actionState(node, "delete");
  if (!node) return null;

  const canDeletePending = deletePending.allowed || deletePlain.allowed;
  const revoked = node.node_status === "revoked";

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent className="overflow-y-auto sm:max-w-xl">
          <SheetHeader>
            <SheetTitle className="technical-value break-all text-[1.0625rem]">{node.id}</SheetTitle>
            <SheetDescription>这台机器的状态、地址和维护操作。</SheetDescription>
          </SheetHeader>

          <PageBody className="mt-section">
            {/* 五轴完整视图只在这里出现一次；原来这上面还压了一排同样内容的徽章 */}
            <ResourceStatePanel state={node} />

            <section className="surface-section">
              <div className="flex flex-wrap items-start justify-between gap-field">
                <div>
                  <h3 className="section-title">机器与 Agent</h3>
                  <p className="section-description">在线只说明机器还连着控制通道，不代表转发目标一定能连通。</p>
                </div>
                {isOwner ? (
                  <ActionGuard resource={node} action="configure">
                    <Button variant="outline" size="sm" onClick={() => setConfigurationOpen(true)}>
                      <Settings2 aria-hidden />
                      {node.configured ? "编辑配置" : "完成配置"}
                    </Button>
                  </ActionGuard>
                ) : null}
              </div>
              <DescriptionList className="mt-card">
                <DescriptionItem term="Agent 版本" mono>{node.agent_version ?? "尚未接入"}</DescriptionItem>
                <DescriptionItem term="最后在线">
                  <span title={node.last_seen_at ? formatDateTime(node.last_seen_at) : undefined}>{formatRelative(node.last_seen_at)}</span>
                </DescriptionItem>
                <DescriptionItem term="线路引用" mono>{node.lines_count}</DescriptionItem>
                <DescriptionItem term="承载转发" mono>{node.forwards_count}</DescriptionItem>
              </DescriptionList>
            </section>

            <section className="surface-section">
              <h3 className="section-title">Agent 观测地址</h3>
              <p className="section-description">创建线路时从这里挑机器要监听的地址。用户连接的公网地址在线路里单独填。</p>
              {node.observed_addresses.length ? (
                <ul className="mt-field divide-y overflow-hidden rounded-lg border">
                  {node.observed_addresses.map((address) => (
                    <li key={`${address.interface_name}-${address.address}`} className="flex items-center justify-between gap-3 px-3 py-2.5">
                      <div className="min-w-0">
                        <span className="technical-value">{address.address}</span>
                        <p className="mt-1 text-label normal-case text-muted-foreground">
                          {address.interface_name || "未知网卡"} · {address.scope || "未知范围"}
                        </p>
                      </div>
                      <div className="flex flex-wrap justify-end gap-1">
                        {address.default_route ? <Badge variant="secondary">默认路由</Badge> : null}
                        {node.listen_ips.includes(address.address) ? <Badge variant="success">已允许绑定</Badge> : null}
                        {node.line_bind_addresses.includes(address.address) ? <Badge>线路使用中</Badge> : null}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-field rounded-lg border border-dashed p-card text-body-sm text-muted-foreground">尚未收到地址观测信息。</p>
              )}
            </section>

            {isOwner && node.configured && !revoked ? (
              <>
                <Separator />
                <ProtocolPolicyEditor node={node} />
              </>
            ) : null}

            <details className="advanced-panel">
              <summary>
                <span className="flex items-center gap-2">
                  <Activity className="size-4" aria-hidden />
                  高级配置摘要
                </span>
                <span className="text-label normal-case text-muted-foreground">角色、容量与调度</span>
              </summary>
              <DescriptionList className="mt-card">
                <DescriptionItem term="节点能力">
                  {node.roles.map((role) => (role === "ingress" ? "接收流量" : "连接目标")).join("、") || "未配置"}
                </DescriptionItem>
                <DescriptionItem term="最大转发" mono>{node.capacity.max_forwards || "未声明"}</DescriptionItem>
                <DescriptionItem term="故障域" mono>{node.failure_domain || "默认"}</DescriptionItem>
              </DescriptionList>
            </details>

            {isOwner ? (
              <>
                <Separator />

                <Section title="维护操作" headingLevel="h3" description="升级会下载并校验服务端配置的安装包。">
                  <div>
                    <ActionGuard resource={node} action="upgrade">
                      <Button variant="outline" disabled={upgrade.isPending} onClick={() => setConfirmUpgrade(true)}>
                        <RefreshCw aria-hidden />
                        在线升级 Agent
                      </Button>
                    </ActionGuard>
                  </div>
                </Section>

                <Section
                  title={<span className="text-danger-ink">危险操作</span>}
                  headingLevel="h3"
                  description="卸载会让机器自己清理干净；吊销只是让服务端不再接受它，不会远程删掉那台机器上的程序和已经生效的转发规则。"
                  className="rounded-xl border border-danger-line p-card"
                >
                  <div className="flex flex-col gap-inline sm:flex-row">
                    {canDeletePending ? (
                      <Button variant="destructive" disabled={deleteNode.isPending} onClick={() => setConfirmDelete(true)}>
                        <Trash2 aria-hidden />
                        删除待处理节点
                      </Button>
                    ) : null}
                    {!revoked && !canDeletePending ? (
                      <>
                        <ActionGuard resource={node} action="uninstall">
                          <Button variant="destructive" disabled={uninstall.isPending} onClick={() => setConfirmUninstall(true)}>
                            <Unplug aria-hidden />
                            卸载 Agent
                          </Button>
                        </ActionGuard>
                        <ActionGuard resource={node} action="revoke">
                          <Button
                            variant="outline"
                            className="border-danger-line text-danger-ink hover:text-danger-ink"
                            disabled={revoke.isPending}
                            onClick={() => setConfirmRevoke(true)}
                          >
                            <ShieldOff aria-hidden />
                            吊销节点身份
                          </Button>
                        </ActionGuard>
                      </>
                    ) : null}
                  </div>
                  {!uninstallState.allowed && !revoked && !canDeletePending ? <BlockedHint reason={uninstallState.reason} /> : null}
                  {revoked ? (
                    <p className="text-body-sm text-muted-foreground">
                      身份已吊销，这台机器不能再接入。它上面剩下的东西需要你自己上机清理。
                    </p>
                  ) : null}
                </Section>
              </>
            ) : null}
          </PageBody>
        </SheetContent>
      </Sheet>

      <NodeConfigurationDialog node={node} open={configurationOpen} onOpenChange={setConfigurationOpen} />
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`删除待处理节点 ${node.id}？`}
        description="节点尚未接入。删除后一次性安装命令失效，记录从列表移除。"
        confirmLabel="删除待处理节点"
        loading={deleteNode.isPending}
        onConfirm={async () => {
          try {
            await deleteNode.mutateAsync(node.id);
            setConfirmDelete(false);
            onOpenChange(false);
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
        confirmLabel="确认卸载 Agent"
        loading={uninstall.isPending}
        onConfirm={async () => {
          try {
            await uninstall.mutateAsync(node.id);
            setConfirmUninstall(false);
            onOpenChange(false);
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
        confirmLabel="确认只吊销身份"
        loading={revoke.isPending}
        onConfirm={async () => {
          try {
            await revoke.mutateAsync(node.id);
            setConfirmRevoke(false);
            onOpenChange(false);
          } catch {
            /* mutation reports error */
          }
        }}
      />
    </>
  );
}

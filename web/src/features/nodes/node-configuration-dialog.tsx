import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "@/lib/api/client";
import type { L4WayNode, NodeRole } from "@/lib/api/types";
import { useUpdateNodeConfiguration } from "./hooks";

const roles: Array<{ value: NodeRole; label: string; description: string }> = [
  { value: "ingress", label: "入口节点", description: "接收公网客户端连接，可作为线路入口。" },
  { value: "exit", label: "出口节点", description: "可作为中转线路的最终出口，或直接连接目标。" },
];

function nonEmptyLines(value: string) {
  return value
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function labelsText(node: L4WayNode) {
  return node.labels
    .map((value) => value.trim())
    .filter((value) => value.includes("="))
    .join("\n");
}

function parseLabels(value: string): Record<string, string> | string {
  const result: Record<string, string> = {};
  for (const line of nonEmptyLines(value)) {
    const separator = line.indexOf("=");
    if (separator < 1 || separator === line.length - 1) return `标签「${line}」应写成 key=value`;
    const key = line.slice(0, separator).trim();
    const item = line.slice(separator + 1).trim();
    if (!/^[a-z0-9][a-z0-9._-]{0,119}$/i.test(key) || !/^[a-z0-9][a-z0-9._-]{0,119}$/i.test(item)) {
      return `标签「${line}」只能使用字母、数字、点、下划线或短横线`;
    }
    result[key] = item;
  }
  return result;
}

function positiveNumber(value: string, label: string, allowEmpty = false): number | string {
  if (!value.trim() && allowEmpty) return 0;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) return `${label}需要是大于 0 的整数`;
  return number;
}

export function NodeConfigurationDialog({
  node,
  open,
  onOpenChange,
}: {
  node: L4WayNode | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const update = useUpdateNodeConfiguration();
  const [enabled, setEnabled] = useState(true);
  const [selectedRoles, setSelectedRoles] = useState<NodeRole[]>(["ingress"]);
  const [listenIPs, setListenIPs] = useState("");
  const [failureDomain, setFailureDomain] = useState("default");
  const [maxForwards, setMaxForwards] = useState("1000");
  const [ingressCapacity, setIngressCapacity] = useState("");
  const [egressCapacity, setEgressCapacity] = useState("");
  const [labels, setLabels] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !node) return;
    setEnabled(node.configured ? node.enabled : true);
    setSelectedRoles(node.roles.length > 0 ? node.roles : ["ingress"]);
    setListenIPs(node.listen_ips.join("\n"));
    setFailureDomain(node.failure_domain || "default");
    setMaxForwards(String(node.capacity.max_forwards || 1000));
    setIngressCapacity(node.capacity.ingress_bits_per_second ? String(node.capacity.ingress_bits_per_second) : "");
    setEgressCapacity(node.capacity.egress_bits_per_second ? String(node.capacity.egress_bits_per_second) : "");
    setLabels(labelsText(node));
    setFormError(null);
  }, [node, open]);

  if (!node) return null;
  const configuredNode = node;
  const profileLocked = configuredNode.forwards_count > 0;
  const nodeIsOnline = configuredNode.status === "online" || configuredNode.status === "needs_configuration";

  function toggleRole(role: NodeRole, checked: boolean) {
    setSelectedRoles((current) => (checked ? [...new Set([...current, role])] : current.filter((item) => item !== role)));
  }

  async function save() {
    setFormError(null);
    if (!nodeIsOnline) {
      setFormError("节点需要先在线，才能发布配置");
      return;
    }
    if (selectedRoles.length === 0) {
      setFormError("至少选择一个节点角色");
      return;
    }
    const addresses = nonEmptyLines(listenIPs);
    if (selectedRoles.includes("ingress") && addresses.length === 0) {
      setFormError("入口节点至少需要一个可监听的公网 IPv4 地址");
      return;
    }
    if (!/^[a-z0-9][a-z0-9._-]{0,119}$/i.test(failureDomain.trim())) {
      setFormError("故障域只能使用字母、数字、点、下划线或短横线");
      return;
    }
    const parsedLabels = parseLabels(labels);
    if (typeof parsedLabels === "string") {
      setFormError(parsedLabels);
      return;
    }
    const parsedMaxForwards = positiveNumber(maxForwards, "最大转发数");
    if (typeof parsedMaxForwards === "string") {
      setFormError(parsedMaxForwards);
      return;
    }
    const parsedIngress = positiveNumber(ingressCapacity, "入口容量", true);
    if (typeof parsedIngress === "string") {
      setFormError(parsedIngress);
      return;
    }
    const parsedEgress = positiveNumber(egressCapacity, "出口容量", true);
    if (typeof parsedEgress === "string") {
      setFormError(parsedEgress);
      return;
    }
    try {
      await update.mutateAsync({
        nodeId: configuredNode.id,
        input: {
          resource_version: configuredNode.resource_version,
          enabled,
          roles: selectedRoles,
          listen_ips: addresses,
          labels: parsedLabels,
          failure_domain: failureDomain.trim(),
          capacity: {
            max_forwards: parsedMaxForwards,
            ...(parsedIngress > 0 ? { ingress_bits_per_second: parsedIngress } : {}),
            ...(parsedEgress > 0 ? { egress_bits_per_second: parsedEgress } : {}),
          },
        },
      });
      onOpenChange(false);
    } catch (error) {
      setFormError(error instanceof ApiError ? error.message : "保存失败，请稍后重试");
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{node.configured ? `配置节点 ${node.id}` : `完成节点 ${node.id} 的配置`}</DialogTitle>
          <DialogDescription>
            先定义节点能做什么、可监听哪些公网地址以及容量上限；完成后它才会出现在可创建线路的节点列表中。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {formError ? <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">{formError}</p> : null}
          {profileLocked ? (
            <p className="rounded-lg border bg-muted/50 px-3 py-2 text-sm leading-6 text-muted-foreground">
              这个节点已经承载转发。为避免线路断流，角色、地址、容量和故障域已锁定；如需改变它们，请先迁移或删除相关线路和转发。
            </p>
          ) : null}

          <div className="flex items-center justify-between rounded-lg border p-3">
            <div>
              <Label htmlFor="node-enabled">启用节点</Label>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">关闭后节点不会被新线路选择，也不会承载新的转发。</p>
            </div>
            <Switch id="node-enabled" checked={enabled} disabled={profileLocked} onCheckedChange={setEnabled} />
          </div>

          <div className="space-y-2">
            <Label>节点角色</Label>
            <div className="grid gap-2 sm:grid-cols-2">
              {roles.map((role) => (
                <label key={role.value} className="flex cursor-pointer items-start gap-2 rounded-lg border p-3 text-sm">
                  <Checkbox
                    checked={selectedRoles.includes(role.value)}
                    disabled={profileLocked}
                    onCheckedChange={(checked) => toggleRole(role.value, checked === true)}
                  />
                  <span><span className="block font-medium">{role.label}</span><span className="mt-0.5 block text-xs leading-5 text-muted-foreground">{role.description}</span></span>
                </label>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="node-listen-ips">可监听的公网 IPv4 地址</Label>
            <Textarea
              id="node-listen-ips"
              value={listenIPs}
              onChange={(event) => setListenIPs(event.target.value)}
              disabled={profileLocked}
              placeholder={selectedRoles.includes("ingress") ? "203.0.113.10\n203.0.113.11" : "出口节点没有公网监听地址时可留空"}
            />
            <p className="text-xs leading-5 text-muted-foreground">每行一个地址。系统不会自动猜测 IP；入口节点至少需要一个地址。</p>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="node-failure-domain">故障域</Label>
              <Input id="node-failure-domain" value={failureDomain} onChange={(event) => setFailureDomain(event.target.value)} disabled={profileLocked} placeholder="例如 hk-zone-a" />
              <p className="text-xs leading-5 text-muted-foreground">用于中转线路的可用性调度。</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="node-max-forwards">最大转发数</Label>
              <Input id="node-max-forwards" type="number" min={1} value={maxForwards} onChange={(event) => setMaxForwards(event.target.value)} disabled={profileLocked} />
              <p className="text-xs leading-5 text-muted-foreground">这台节点允许承载的转发上限。</p>
            </div>
          </div>

          <details className="rounded-lg border p-3">
            <summary className="cursor-pointer text-sm font-medium">高级容量与标签</summary>
            <div className="mt-3 space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5"><Label htmlFor="node-ingress-capacity">入口容量（bps）</Label><Input id="node-ingress-capacity" inputMode="numeric" value={ingressCapacity} onChange={(event) => setIngressCapacity(event.target.value)} disabled={profileLocked} placeholder="留空表示不声明" /></div>
                <div className="space-y-1.5"><Label htmlFor="node-egress-capacity">出口容量（bps）</Label><Input id="node-egress-capacity" inputMode="numeric" value={egressCapacity} onChange={(event) => setEgressCapacity(event.target.value)} disabled={profileLocked} placeholder="留空表示不声明" /></div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="node-labels">标签</Label>
                <Textarea id="node-labels" value={labels} onChange={(event) => setLabels(event.target.value)} placeholder={"region=hk\nprovider=example"} />
                <p className="text-xs leading-5 text-muted-foreground">每行一个 key=value。标签只用于筛选和识别，不向租户暴露。</p>
              </div>
            </div>
          </details>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={update.isPending}>取消</Button>
          <Button type="button" onClick={save} disabled={update.isPending || !nodeIsOnline}>{update.isPending ? "发布中…" : "发布节点配置"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

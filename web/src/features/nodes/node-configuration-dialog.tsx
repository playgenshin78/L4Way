import { AlertCircle, SlidersHorizontal } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { blockedReasonText, hasAllowedAction } from "@/components/shared/resource-state";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "@/lib/api/client";
import type { L4WayNode, NodeRole } from "@/lib/api/types";
import { useUpdateNodeConfiguration } from "./hooks";

const roles: Array<{ value: NodeRole; label: string; description: string }> = [
  { value: "ingress", label: "接收流量", description: "可被线路选作承载节点" },
  { value: "exit", label: "连接目标", description: "可供中转线路作为出口" },
];

function labelsText(node: L4WayNode) {
  return node.labels.join("\n");
}

function parseLabels(value: string): Record<string, string> | string {
  const result: Record<string, string> = {};
  for (const raw of value.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const separator = line.indexOf("=");
    if (separator < 1) return `标签“${line}”应使用 key=value 格式`;
    const key = line.slice(0, separator).trim();
    const item = line.slice(separator + 1).trim();
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(key)) return `标签名“${key}”格式无效`;
    result[key] = item;
  }
  return result;
}

export function NodeConfigurationDialog({ node, open, onOpenChange }: { node: L4WayNode | null; open: boolean; onOpenChange: (open: boolean) => void }) {
  const update = useUpdateNodeConfiguration();
  const [allowNewWork, setAllowNewWork] = useState(true);
  const [selectedRoles, setSelectedRoles] = useState<NodeRole[]>(["ingress", "exit"]);
  const [selectedAddresses, setSelectedAddresses] = useState<string[]>([]);
  const [failureDomain, setFailureDomain] = useState("");
  const [maxForwards, setMaxForwards] = useState("1000");
  const [ingressCapacity, setIngressCapacity] = useState("");
  const [egressCapacity, setEgressCapacity] = useState("");
  const [labels, setLabels] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const observedAddresses = useMemo(() => {
    if (!node) return [];
    const byAddress = new Map(node.observed_addresses.map((item) => [item.address, item]));
    for (const address of node.listen_ips) if (!byAddress.has(address)) byAddress.set(address, { address, interface_name: "已配置", scope: "unknown", default_route: false });
    return [...byAddress.values()];
  }, [node]);

  useEffect(() => {
    if (!open || !node) return;
    setAllowNewWork(node.configured ? node.allow_new_work : true);
    setSelectedRoles(node.roles.length ? node.roles : ["ingress", "exit"]);
    const defaults = node.listen_ips.length ? node.listen_ips : node.observed_addresses.filter((address) => address.default_route).map((address) => address.address);
    setSelectedAddresses(defaults.length ? defaults : node.observed_addresses.map((address) => address.address));
    setFailureDomain(node.failure_domain || "");
    setMaxForwards(String(node.capacity.max_forwards || 1000));
    setIngressCapacity(node.capacity.ingress_bits_per_second ? String(node.capacity.ingress_bits_per_second) : "");
    setEgressCapacity(node.capacity.egress_bits_per_second ? String(node.capacity.egress_bits_per_second) : "");
    setLabels(labelsText(node));
    setFormError(null);
  }, [node, open]);

  if (!node) return null;
  const currentNode = node;
  const canConfigure = hasAllowedAction(currentNode, "configure");

  function toggleRole(role: NodeRole, checked: boolean) {
    setSelectedRoles((current) => checked ? [...new Set([...current, role])] : current.filter((item) => item !== role));
  }

  function toggleAddress(address: string, checked: boolean) {
    setSelectedAddresses((current) => checked ? [...new Set([...current, address])] : current.filter((item) => item !== address));
  }

  function optionalPositiveInteger(value: string, label: string) {
    if (!value.trim()) return 0;
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < 1) return `${label}需要是大于 0 的整数`;
    return parsed;
  }

  async function save() {
    setFormError(null);
    if (!canConfigure) return setFormError(blockedReasonText(currentNode));
    if (!selectedRoles.length) return setFormError("至少保留一种节点能力");
    if (selectedRoles.includes("ingress") && !selectedAddresses.length) return setFormError("接收流量需要至少选择一个节点接收地址");
    const parsedMax = optionalPositiveInteger(maxForwards, "最大转发数");
    const parsedIngress = optionalPositiveInteger(ingressCapacity, "入口容量");
    const parsedEgress = optionalPositiveInteger(egressCapacity, "出口容量");
    const parsedLabels = parseLabels(labels);
    const validationError = [parsedMax, parsedIngress, parsedEgress, parsedLabels].find((value) => typeof value === "string");
    if (typeof validationError === "string") return setFormError(validationError);
    if (failureDomain && !/^[a-z0-9][a-z0-9._-]{0,119}$/i.test(failureDomain)) return setFormError("故障域格式无效");
    try {
      await update.mutateAsync({
        nodeId: currentNode.id,
        input: {
          resource_version: currentNode.resource_version,
          allow_new_work: allowNewWork,
          roles: selectedRoles,
          listen_ips: selectedAddresses,
          labels: parsedLabels as Record<string, string>,
          failure_domain: failureDomain || "default",
          capacity: {
            max_forwards: parsedMax as number,
            ...((parsedIngress as number) > 0 ? { ingress_bits_per_second: parsedIngress as number } : {}),
            ...((parsedEgress as number) > 0 ? { egress_bits_per_second: parsedEgress as number } : {}),
          },
        },
      });
      onOpenChange(false);
    } catch (error) {
      setFormError(error instanceof ApiError ? error.message : "保存失败，请稍后重试");
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex h-full flex-col overflow-y-auto sm:max-w-xl">
        <SheetHeader><SheetTitle>{node.configured ? `配置节点 ${node.id}` : `完成节点 ${node.id} 的配置`}</SheetTitle><SheetDescription>普通配置只需选择 Agent 观测到的接收地址；角色、容量和故障域保留默认即可。</SheetDescription></SheetHeader>
        <div className="mt-5 flex flex-1 flex-col gap-5">
          {formError ? <p role="alert" className="form-error">{formError}</p> : null}
          {!canConfigure ? <p className="flex items-start gap-2 rounded-lg border border-warn-line bg-warn-surface p-3 text-body-sm"><AlertCircle className="mt-1 size-4 shrink-0 text-warn-ink" aria-hidden />{blockedReasonText(node)}</p> : null}

          <section className="form-section">
            <div className="flex items-center justify-between gap-4"><div><Label htmlFor="allow-new-work">接收新业务</Label><p className="mt-1 text-body-sm text-muted-foreground">关闭后保留现有业务，但新线路不会再选择这台节点。</p></div><Switch id="allow-new-work" checked={allowNewWork} onCheckedChange={setAllowNewWork} disabled={!canConfigure} /></div>
          </section>

          <section className="form-section">
            <div><h3 className="section-title">节点接收地址</h3><p className="section-description">由 Agent 直接观测，既可以是内网地址，也可以是公网地址；公网访问地址在线路中单独填写。</p></div>
            {observedAddresses.length ? <div className="grid gap-2">{observedAddresses.map((item) => <label key={item.address} className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border p-3"><span className="flex min-w-0 items-center gap-3"><Checkbox checked={selectedAddresses.includes(item.address)} onCheckedChange={(checked) => toggleAddress(item.address, checked === true)} disabled={!canConfigure} /><span className="min-w-0"><span className="technical-value block truncate">{item.address}</span><span className="mt-1 block text-body-sm text-muted-foreground">{item.interface_name || "未知网卡"} · {item.default_route ? "默认路由" : item.scope || "本机地址"}</span></span></span>{node.line_bind_addresses.includes(item.address) ? <span className="shrink-0 text-label normal-case font-medium text-primary">线路使用中</span> : null}</label>)}</div> : <p className="rounded-lg border border-dashed p-4 text-body-sm text-muted-foreground">Agent 尚未报告本机地址。节点恢复连接并完成一次心跳后再配置。</p>}
          </section>

          <details className="advanced-panel">
            <summary><span className="flex items-center gap-2"><SlidersHorizontal className="size-4" aria-hidden />高级设置</span><span className="text-body-sm text-muted-foreground">默认同时支持接收与出口</span></summary>
            <div className="mt-4 space-y-5">
              <div><Label>节点能力</Label><div className="mt-2 grid gap-2 sm:grid-cols-2">{roles.map((role) => <label key={role.value} className="flex cursor-pointer items-start gap-2 rounded-lg border p-3 text-body"><Checkbox checked={selectedRoles.includes(role.value)} onCheckedChange={(checked) => toggleRole(role.value, checked === true)} disabled={!canConfigure} /><span><span className="block font-medium">{role.label}</span><span className="mt-1 block text-body-sm text-muted-foreground">{role.description}</span></span></label>)}</div><p className="mt-2 text-body-sm text-muted-foreground">普通节点建议保留两项。只有复杂拓扑才需要修改。</p></div>
              <div className="grid gap-3 sm:grid-cols-2"><div><Label htmlFor="max-forwards">最大转发数</Label><Input id="max-forwards" className="mt-1.5" type="number" min={1} value={maxForwards} onChange={(event) => setMaxForwards(event.target.value)} disabled={!canConfigure} /></div><div><Label htmlFor="failure-domain">故障域</Label><Input id="failure-domain" className="mt-1.5" value={failureDomain} onChange={(event) => setFailureDomain(event.target.value)} disabled={!canConfigure} placeholder="留空使用默认值" /></div></div>
              <div className="grid gap-3 sm:grid-cols-2"><div><Label htmlFor="ingress-capacity">入口容量（bps）</Label><Input id="ingress-capacity" className="mt-1.5" inputMode="numeric" value={ingressCapacity} onChange={(event) => setIngressCapacity(event.target.value)} disabled={!canConfigure} placeholder="留空不声明" /></div><div><Label htmlFor="egress-capacity">出口容量（bps）</Label><Input id="egress-capacity" className="mt-1.5" inputMode="numeric" value={egressCapacity} onChange={(event) => setEgressCapacity(event.target.value)} disabled={!canConfigure} placeholder="留空不声明" /></div></div>
              <div><Label htmlFor="node-labels">标签</Label><Textarea id="node-labels" className="mt-1.5" value={labels} onChange={(event) => setLabels(event.target.value)} disabled={!canConfigure} placeholder={"region=hk\nprovider=example"} /><p className="mt-1 text-body-sm text-muted-foreground">每行一个 key=value，仅供 Owner 识别和高级调度。</p></div>
            </div>
          </details>
        </div>
        <SheetFooter className="sticky bottom-0 mt-5 border-t bg-background/95 py-4 backdrop-blur"><Button variant="outline" onClick={() => onOpenChange(false)} disabled={update.isPending}>取消</Button><Button onClick={save} disabled={update.isPending || !canConfigure}>{update.isPending ? "提交中…" : "保存节点配置"}</Button></SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

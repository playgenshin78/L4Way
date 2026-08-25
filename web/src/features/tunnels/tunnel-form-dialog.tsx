import { zodResolver } from "@hookform/resolvers/zod";
import { AlertTriangle, Network, SlidersHorizontal } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { Link } from "react-router";
import { z } from "zod";

import { blockedReasonText, hasAllowedAction } from "@/components/shared/resource-state";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { ApiError } from "@/lib/api/client";
import type { FabricConnection, L4WayNode, Line, LineInput, Tenant } from "@/lib/api/types";
import { useCreateLine, useUpdateLine } from "./hooks";

const schema = z.object({
  name: z.string().trim().min(1, "请输入线路名称").max(128, "线路名称不能超过 128 个字符"),
  access_host: z.string().trim().min(1, "请输入客户端访问地址").refine((value) => !value.includes("://") && !value.includes("/"), "只填写 IP 或域名，不要包含协议和路径"),
  type: z.enum(["direct", "relay"]),
  ingress_node_id: z.string().min(1, "请选择承载节点"),
  exit_node_id: z.string(),
  bind_address: z.string().min(1, "请选择节点接收地址"),
  port_start: z.coerce.number().int().min(1, "端口范围应为 1–65535").max(65535, "端口范围应为 1–65535"),
  port_end: z.coerce.number().int().min(1, "端口范围应为 1–65535").max(65535, "端口范围应为 1–65535"),
  tenant_ids: z.array(z.string()),
  allow_new_forwards: z.boolean(),
}).superRefine((values, context) => {
  if (values.type === "relay" && !values.exit_node_id) context.addIssue({ code: z.ZodIssueCode.custom, path: ["exit_node_id"], message: "中转线路需要选择出口节点" });
  if (values.type === "relay" && values.ingress_node_id === values.exit_node_id) context.addIssue({ code: z.ZodIssueCode.custom, path: ["exit_node_id"], message: "两端节点不能相同" });
  if (values.port_start > values.port_end) context.addIssue({ code: z.ZodIssueCode.custom, path: ["port_end"], message: "结束端口不能小于起始端口" });
});

type Values = z.infer<typeof schema>;

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  line: Line | null;
  nodes: L4WayNode[];
  tenants: Tenant[];
  connections: FabricConnection[];
  inUse?: boolean;
}

function isConnected(connections: FabricConnection[], first: string, second: string) {
  return connections.some((connection) => (connection.first_node_id === first && connection.second_node_id === second) || (connection.first_node_id === second && connection.second_node_id === first));
}

export function LineFormDialog({ open, onOpenChange, line, nodes, tenants, connections }: Props) {
  const create = useCreateLine();
  const update = useUpdateLine();
  const [serverError, setServerError] = useState<string | null>(null);
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { name: "", access_host: "", type: "direct", ingress_node_id: "", exit_node_id: "", bind_address: "", port_start: 20000, port_end: 29999, tenant_ids: [], allow_new_forwards: true },
  });
  const isEdit = line !== null;
  const pending = create.isPending || update.isPending;
  const ingressID = form.watch("ingress_node_id");
  const type = form.watch("type");
  const ingress = useMemo(() => nodes.find((node) => node.id === ingressID) ?? null, [ingressID, nodes]);
  const selectableNodes = useMemo(() => nodes.filter((node) => node.configured && node.node_status !== "revoked" || node.id === line?.ingress_node_id || node.id === line?.exit_node_id), [line, nodes]);
  const bindAddresses = useMemo(() => {
    const values = ingress?.observed_addresses.map((address) => address.address) ?? [];
    if (line?.bind_address && line.ingress_node_id === ingressID) values.push(line.bind_address);
    return [...new Set(values)];
  }, [ingress, ingressID, line]);
  const canEdit = !line || hasAllowedAction(line, "edit");
  const topologyLocked = Boolean(line?.blocked_reasons.some((reason) => reason === "line_has_forwards" || reason === "line_cleanup_pending"));

  useEffect(() => {
    if (!open) return;
    setServerError(null);
    form.reset({
      name: line?.name ?? "",
      access_host: line?.access_host ?? "",
      type: line?.type ?? "direct",
      ingress_node_id: line?.ingress_node_id ?? "",
      exit_node_id: line?.exit_node_id ?? "",
      bind_address: line?.bind_address ?? "",
      port_start: line?.port_start ?? 20000,
      port_end: line?.port_end ?? 29999,
      tenant_ids: line?.tenant_ids ?? [],
      allow_new_forwards: line?.allow_new_forwards ?? true,
    });
  }, [form, line, open]);

  useEffect(() => {
    if (topologyLocked) return;
    const current = form.getValues("bind_address");
    if (current && !bindAddresses.includes(current)) form.setValue("bind_address", "");
    if (type === "direct") form.setValue("exit_node_id", "");
  }, [bindAddresses, form, topologyLocked, type]);

  async function submit(values: Values) {
    setServerError(null);
    if (line && !canEdit) return setServerError(blockedReasonText(line));
    const input: LineInput = {
      name: values.name,
      access_host: values.access_host,
      bind_address: values.bind_address,
      type: values.type,
      ingress_node_id: values.ingress_node_id,
      exit_node_id: values.type === "relay" ? values.exit_node_id : undefined,
      port_start: values.port_start,
      port_end: values.port_end,
      tenant_ids: values.tenant_ids,
      allow_new_forwards: values.allow_new_forwards,
      resource_version: line?.resource_version,
    };
    try {
      if (line) await update.mutateAsync({ id: line.id, input });
      else await create.mutateAsync(input);
      onOpenChange(false);
    } catch (error) {
      setServerError(error instanceof ApiError ? error.message : "保存失败，请稍后重试");
    }
  }

  const selectedExit = form.watch("exit_node_id");
  const connectionReady = type !== "relay" || !ingressID || !selectedExit || isConnected(connections, ingressID, selectedExit);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex h-full flex-col overflow-y-auto sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>{isEdit ? `编辑线路「${line.name}」` : "创建线路"}</SheetTitle>
          <SheetDescription>线路把客户端访问入口与 L4Way 节点的本机接收地址明确分开。</SheetDescription>
        </SheetHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(submit)} className="mt-5 flex flex-1 flex-col gap-5" noValidate>
            {serverError ? <p role="alert" className="form-error">{serverError}</p> : null}
            {line && !canEdit ? <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/5 p-3 text-sm leading-6"><AlertTriangle className="mt-1 size-4 shrink-0 text-warning" aria-hidden />{blockedReasonText(line)}</div> : null}
            {topologyLocked && canEdit ? <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/5 p-3 text-sm leading-6"><AlertTriangle className="mt-1 size-4 shrink-0 text-warning" aria-hidden /><span>这条线路当前承载 {line?.forwards_count ?? 0} 条转发。名称、客户端访问地址、准入和租户授权仍可修改；节点、接收地址和端口池保持锁定。{line ? ` ${blockedReasonText(line)}` : ""}</span></div> : null}

            <section className="form-section">
              <div><h3 className="section-title">基础信息</h3><p className="section-description">这些内容会直接影响用户如何识别和使用线路。</p></div>
              <FormField control={form.control} name="name" render={({ field }) => <FormItem><FormLabel>线路名称</FormLabel><FormControl><Input placeholder="例如：香港公网入口" disabled={!canEdit || pending} {...field} /></FormControl><FormDescription>租户创建转发时会看到这个名称。</FormDescription><FormMessage /></FormItem>} />
              <FormField control={form.control} name="access_host" render={({ field }) => <FormItem><FormLabel>客户端访问地址</FormLabel><FormControl><Input className="font-mono" placeholder="例如 edge.example.com 或 203.0.113.10" disabled={!canEdit || pending} {...field} /></FormControl><FormDescription>用户真正连接的公网 IP、域名、上游 nftables 或负载均衡入口；无需与节点接收地址相同。</FormDescription><FormMessage /></FormItem>} />
              <FormField control={form.control} name="allow_new_forwards" render={({ field }) => <FormItem className="flex items-center justify-between gap-4 rounded-lg border p-3"><div><FormLabel>允许创建新转发</FormLabel><FormDescription>关闭后只保留现有业务，不影响已经运行的转发。</FormDescription></div><FormControl><Switch checked={field.value} onCheckedChange={field.onChange} disabled={!canEdit || pending} /></FormControl></FormItem>} />
            </section>

            <section className="form-section">
              <div><h3 className="section-title">节点接收</h3><p className="section-description">选择实际运行 Agent 的机器，以及它在本机接收数据的地址。</p></div>
              <FormField control={form.control} name="ingress_node_id" render={({ field }) => <FormItem><FormLabel>承载节点</FormLabel><Select value={field.value} onValueChange={field.onChange} disabled={!canEdit || pending || topologyLocked}><FormControl><SelectTrigger><SelectValue placeholder="选择节点" /></SelectTrigger></FormControl><SelectContent>{selectableNodes.map((node) => <SelectItem key={node.id} value={node.id}>{node.id}{node.node_status === "offline" ? "（离线）" : ""}</SelectItem>)}</SelectContent></Select><FormDescription>普通直连线路只需要一台节点。</FormDescription><FormMessage /></FormItem>} />
              <FormField control={form.control} name="bind_address" render={({ field }) => <FormItem><FormLabel>节点接收地址</FormLabel><Select value={field.value} onValueChange={field.onChange} disabled={!canEdit || pending || topologyLocked || !ingress}><FormControl><SelectTrigger><SelectValue placeholder={ingress ? "选择 Agent 观测地址" : "先选择节点"} /></SelectTrigger></FormControl><SelectContent>{bindAddresses.map((address) => <SelectItem key={address} value={address}><span className="font-mono">{address}</span></SelectItem>)}</SelectContent></Select><FormDescription>只能从 Agent 报告的本机 IPv4 中选择；它可以是内网地址。</FormDescription><FormMessage /></FormItem>} />
            </section>

            <details className="advanced-panel">
              <summary><span className="flex items-center gap-2"><SlidersHorizontal className="size-4" aria-hidden />高级拓扑与端口池</span><span className="technical-value text-xs">{type === "relay" ? "中转" : "直连"} · {form.watch("port_start")}–{form.watch("port_end")}</span></summary>
              <div className="mt-4 space-y-4">
                <FormField control={form.control} name="type" render={({ field }) => <FormItem><FormLabel>线路类型</FormLabel><Select value={field.value} onValueChange={field.onChange} disabled={!canEdit || pending || isEdit}><FormControl><SelectTrigger><SelectValue /></SelectTrigger></FormControl><SelectContent><SelectItem value="direct">直连（节点直接连接目标）</SelectItem><SelectItem value="relay">中转（经另一台节点出口）</SelectItem></SelectContent></Select><FormDescription>线路类型创建后固定；绝大多数场景使用直连。</FormDescription><FormMessage /></FormItem>} />
                {type === "relay" ? <FormField control={form.control} name="exit_node_id" render={({ field }) => <FormItem><FormLabel>出口节点</FormLabel><Select value={field.value} onValueChange={field.onChange} disabled={!canEdit || pending || topologyLocked}><FormControl><SelectTrigger><SelectValue placeholder="选择出口节点" /></SelectTrigger></FormControl><SelectContent>{selectableNodes.filter((node) => node.id !== ingressID).map((node) => <SelectItem key={node.id} value={node.id}>{node.id}</SelectItem>)}</SelectContent></Select><FormDescription>{connectionReady ? "两台节点之间需要已配置节点连接。" : <span className="text-warning">尚未发现两台节点之间的连接，请先到 <Link className="underline" to="/nodes">节点页</Link> 建立。</span>}</FormDescription><FormMessage /></FormItem>} /> : null}
                <div className="grid gap-3 sm:grid-cols-2"><FormField control={form.control} name="port_start" render={({ field }) => <FormItem><FormLabel>起始端口</FormLabel><FormControl><Input type="number" inputMode="numeric" disabled={!canEdit || pending || topologyLocked} {...field} /></FormControl><FormMessage /></FormItem>} /><FormField control={form.control} name="port_end" render={({ field }) => <FormItem><FormLabel>结束端口</FormLabel><FormControl><Input type="number" inputMode="numeric" disabled={!canEdit || pending || topologyLocked} {...field} /></FormControl><FormMessage /></FormItem>} /></div>
              </div>
            </details>

            <section className="form-section">
              <div><h3 className="section-title">租户授权</h3><p className="section-description">只有勾选的租户能使用这条线路创建转发。</p></div>
              <div className="grid gap-2 sm:grid-cols-2">{tenants.map((tenant) => <FormField key={tenant.id} control={form.control} name="tenant_ids" render={({ field }) => <label className="flex cursor-pointer items-center gap-2 rounded-lg border p-3 text-sm"><Checkbox checked={field.value.includes(tenant.id)} disabled={!canEdit || pending} onCheckedChange={(checked) => field.onChange(checked ? [...new Set([...field.value, tenant.id])] : field.value.filter((id) => id !== tenant.id))} /><span className="min-w-0 truncate">{tenant.display_name}</span></label>} />)}</div>
            </section>

            <SheetFooter className="sticky bottom-0 mt-auto border-t bg-background/95 py-4 backdrop-blur">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>取消</Button>
              <Button type="submit" disabled={pending || !canEdit}>{pending ? "提交中…" : isEdit ? "保存线路" : "创建线路"}</Button>
            </SheetFooter>
          </form>
        </Form>
      </SheetContent>
    </Sheet>
  );
}

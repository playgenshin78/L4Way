import { zodResolver } from "@hookform/resolvers/zod";
import { useEffect, useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { Link } from "react-router";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { ApiError } from "@/lib/api/client";
import type { FabricConnection, L4WayNode, Line, LineInput, Tenant } from "@/lib/api/types";
import { useCreateLine, useUpdateLine } from "./hooks";

const schema = z
  .object({
    name: z.string().trim().min(1, "请输入线路名称").max(128, "线路名称不能超过 128 个字符"),
    type: z.enum(["direct", "relay"]),
    ingress_node_id: z.string().min(1, "请选择入口节点"),
    exit_node_id: z.string(),
    listen_address: z.string().min(1, "请选择对外入口 IP"),
    port_start: z.coerce.number().int().min(1, "端口范围应为 1–65535").max(65535, "端口范围应为 1–65535"),
    port_end: z.coerce.number().int().min(1, "端口范围应为 1–65535").max(65535, "端口范围应为 1–65535"),
    tenant_ids: z.array(z.string()),
    allow_new_forwards: z.boolean(),
  })
  .superRefine((values, ctx) => {
    if (values.type === "relay" && !values.exit_node_id) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["exit_node_id"], message: "中转线路需要选择出口节点" });
    }
    if (values.type === "relay" && values.ingress_node_id === values.exit_node_id) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["exit_node_id"], message: "入口节点和出口节点不能相同" });
    }
    if (values.port_start > values.port_end) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["port_end"], message: "结束端口不能小于起始端口" });
    }
  });

type Values = z.infer<typeof schema>;

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  line: Line | null;
  nodes: L4WayNode[];
  tenants: Tenant[];
  connections: FabricConnection[];
  inUse: boolean;
}

function nodesConnected(connections: FabricConnection[], firstNodeID: string, secondNodeID: string) {
  return connections.some(
    (connection) =>
      (connection.first_node_id === firstNodeID && connection.second_node_id === secondNodeID) ||
      (connection.first_node_id === secondNodeID && connection.second_node_id === firstNodeID),
  );
}

// The source filename is retained to avoid a needless file move while the UI
// uses only the product term “线路”.
export function LineFormDialog({ open, onOpenChange, line, nodes, tenants, connections, inUse }: Props) {
  const create = useCreateLine();
  const update = useUpdateLine();
  const [serverError, setServerError] = useState<string | null>(null);
  const isEdit = line !== null;
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: "", type: "direct", ingress_node_id: "", exit_node_id: "", listen_address: "",
      port_start: 20000, port_end: 29999, tenant_ids: [], allow_new_forwards: true,
    },
  });
  const ingressID = form.watch("ingress_node_id");
  const type = form.watch("type");
  const selectedIngress = useMemo(() => nodes.find((node) => node.id === ingressID), [nodes, ingressID]);
  const eligibleIngressNodes = useMemo(
    () => nodes.filter((node) => (node.status === "online" && node.configured && node.enabled && node.roles.includes("ingress")) || node.id === line?.ingress_node_id),
    [line?.ingress_node_id, nodes],
  );
  const eligibleExitNodes = useMemo(() => {
    if (type === "relay" && !ingressID) return [];
    return nodes.filter((node) => {
      const configuredExit = node.status === "online" && node.configured && node.enabled && node.roles.includes("exit");
      const existingExit = node.id === line?.exit_node_id;
      if (!configuredExit && !existingExit) return false;
      if (type !== "relay") return true;
      return existingExit || nodesConnected(connections, ingressID, node.id);
    });
  }, [connections, ingressID, line?.exit_node_id, nodes, type]);
  const pending = create.isPending || update.isPending;

  useEffect(() => {
    if (!open) return;
    setServerError(null);
    form.reset({
      name: line?.name ?? "",
      type: line?.type ?? "direct",
      ingress_node_id: line?.ingress_node_id ?? "",
      exit_node_id: line?.exit_node_id ?? "",
      listen_address: line?.listen_address ?? "",
      port_start: line?.port_start ?? 20000,
      port_end: line?.port_end ?? 29999,
      tenant_ids: line?.tenant_ids ?? [],
      allow_new_forwards: line?.allow_new_forwards ?? true,
    });
  }, [open, line, form]);

  useEffect(() => {
    if (type === "direct") form.setValue("exit_node_id", "");
  }, [form, type]);

  useEffect(() => {
    const listenAddress = form.getValues("listen_address");
    if (listenAddress && !selectedIngress?.listen_ips.includes(listenAddress)) form.setValue("listen_address", "");
    if (form.getValues("exit_node_id") === ingressID) form.setValue("exit_node_id", "");
  }, [form, ingressID, selectedIngress]);

  useEffect(() => {
    if (type !== "relay") return;
    const exitID = form.getValues("exit_node_id");
    if (exitID && !eligibleExitNodes.some((node) => node.id === exitID)) form.setValue("exit_node_id", "");
  }, [eligibleExitNodes, form, type]);

  async function onSubmit(values: Values) {
    setServerError(null);
    const input: LineInput = {
      ...values,
      exit_node_id: values.type === "relay" ? values.exit_node_id : undefined,
      resource_version: line?.resource_version,
    };
    try {
      if (line) {
        await update.mutateAsync({ id: line.id, input });
      } else {
        await create.mutateAsync(input);
      }
      onOpenChange(false);
    } catch (error) {
      setServerError(error instanceof ApiError ? error.message : "保存失败，请稍后重试");
    }
  }

  const immutableDisabled = pending || (isEdit && inUse);
	const typeDisabled = pending || isEdit;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{isEdit ? `编辑线路 ${line?.name}` : "创建线路"}</DialogTitle>
          <DialogDescription>先固定对外入口和端口范围，再把线路分配给可使用它的租户。</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4" noValidate>
            {serverError ? <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">{serverError}</p> : null}
            {inUse ? <p className="rounded-lg border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">这条线路已有转发在使用；只能修改名称、租户分配和是否允许新建。</p> : null}
            <FormField control={form.control} name="name" render={({ field }) => (
              <FormItem><FormLabel>线路名称</FormLabel><FormControl><Input placeholder="例如：美国入口线路" {...field} /></FormControl><FormDescription>租户创建转发时看到的名称。</FormDescription><FormMessage /></FormItem>
            )} />
            <FormField control={form.control} name="type" render={({ field }) => (
              <FormItem><FormLabel>线路类型</FormLabel><Select value={field.value} onValueChange={field.onChange} disabled={typeDisabled}><FormControl><SelectTrigger><SelectValue /></SelectTrigger></FormControl><SelectContent><SelectItem value="direct">直连线路</SelectItem><SelectItem value="relay">中转线路</SelectItem></SelectContent></Select><FormDescription>{isEdit ? "线路类型创建后固定；如需更换类型，请新建一条线路。" : type === "relay" ? "流量会经过指定出口节点后再连接目标。" : "入口节点直接连接目标地址。"}</FormDescription><FormMessage /></FormItem>
            )} />
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField control={form.control} name="ingress_node_id" render={({ field }) => (
                <FormItem><FormLabel>入口节点</FormLabel><Select value={field.value} onValueChange={field.onChange} disabled={immutableDisabled || eligibleIngressNodes.length === 0}><FormControl><SelectTrigger><SelectValue placeholder={eligibleIngressNodes.length === 0 ? "没有已配置的在线入口节点" : "请选择入口节点"} /></SelectTrigger></FormControl><SelectContent>{eligibleIngressNodes.map((node) => <SelectItem key={node.id} value={node.id}>{node.id}{node.id === line?.ingress_node_id && node.status !== "online" ? "（现有线路节点）" : ""}</SelectItem>)}</SelectContent></Select><FormDescription>只显示已在线、已配置且启用入口角色的节点。</FormDescription><FormMessage /></FormItem>
              )} />
              {type === "relay" ? <FormField control={form.control} name="exit_node_id" render={({ field }) => (
                <FormItem><FormLabel>出口节点</FormLabel><Select value={field.value} onValueChange={field.onChange} disabled={immutableDisabled || eligibleExitNodes.filter((node) => node.id !== ingressID).length === 0}><FormControl><SelectTrigger><SelectValue placeholder={!ingressID ? "请先选择入口节点" : "请选择出口节点"} /></SelectTrigger></FormControl><SelectContent>{eligibleExitNodes.filter((node) => node.id !== ingressID).map((node) => <SelectItem key={node.id} value={node.id}>{node.id}{node.id === line?.exit_node_id && node.status !== "online" ? "（现有线路节点）" : ""}</SelectItem>)}</SelectContent></Select><FormDescription>{!ingressID ? "先选择入口节点；出口列表会只保留已建立节点连接的节点。" : eligibleExitNodes.filter((node) => node.id !== ingressID).length === 0 ? <>还没有可用出口节点。请先到 <Link className="text-primary underline-offset-2 hover:underline" to="/nodes">节点</Link> 建立连接。</> : "只显示与入口节点已连接、在线、已配置且启用出口角色的节点。"}</FormDescription><FormMessage /></FormItem>
              )} /> : <div className="hidden sm:block" />}
            </div>
            <FormField control={form.control} name="listen_address" render={({ field }) => (
              <FormItem><FormLabel>对外入口 IP</FormLabel><Select value={field.value} onValueChange={field.onChange} disabled={immutableDisabled || !selectedIngress || selectedIngress.listen_ips.length === 0}><FormControl><SelectTrigger><SelectValue placeholder={!selectedIngress ? "请先选择入口节点" : selectedIngress.listen_ips.length === 0 ? "该节点没有可用 IP" : "请选择入口 IP"} /></SelectTrigger></FormControl><SelectContent>{selectedIngress?.listen_ips.map((address) => <SelectItem key={address} value={address}>{address}</SelectItem>)}</SelectContent></Select><FormDescription>系统不会自动猜测 IP，请按服务器实际地址选择。</FormDescription><FormMessage /></FormItem>
            )} />
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField control={form.control} name="port_start" render={({ field }) => <FormItem><FormLabel>自动端口起始</FormLabel><FormControl><Input type="number" inputMode="numeric" disabled={immutableDisabled} {...field} /></FormControl><FormMessage /></FormItem>} />
              <FormField control={form.control} name="port_end" render={({ field }) => <FormItem><FormLabel>自动端口结束</FormLabel><FormControl><Input type="number" inputMode="numeric" disabled={immutableDisabled} {...field} /></FormControl><FormMessage /></FormItem>} />
            </div>
            <FormField control={form.control} name="tenant_ids" render={({ field }) => (
              <FormItem><FormLabel>可使用该线路的租户</FormLabel><div className="grid gap-2 rounded-lg border p-3 sm:grid-cols-2">{tenants.length === 0 ? <p className="text-sm text-muted-foreground">暂时没有租户；创建后可再回来分配。</p> : tenants.map((tenant) => { const checked = field.value.includes(tenant.id); return <label key={tenant.id} className="flex cursor-pointer items-center gap-2 text-sm"><Checkbox checked={checked} onCheckedChange={(value) => field.onChange(value === true ? [...field.value, tenant.id] : field.value.filter((id) => id !== tenant.id))} /><span>{tenant.display_name}</span><span className="text-xs text-muted-foreground">@{tenant.username}</span></label>; })}</div><FormDescription>移除租户后，该租户在这条线路上的转发会自动暂停。</FormDescription><FormMessage /></FormItem>
            )} />
            <FormField control={form.control} name="allow_new_forwards" render={({ field }) => (
              <FormItem className="flex items-center justify-between rounded-lg border p-3"><div><FormLabel>允许创建新转发</FormLabel><FormDescription>关闭后已有转发继续运行，但不能再使用这条线路创建新转发。</FormDescription></div><FormControl><Switch checked={field.value} onCheckedChange={field.onChange} aria-label="允许创建新转发" /></FormControl></FormItem>
            )} />
            <DialogFooter><Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>取消</Button><Button type="submit" disabled={pending}>{pending ? "保存中…" : isEdit ? "保存线路" : "创建线路"}</Button></DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

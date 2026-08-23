import { zodResolver } from "@hookform/resolvers/zod";
import { useEffect, useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ApiError } from "@/lib/api/client";
import type { FabricConnection, L4WayNode } from "@/lib/api/types";
import { useCreateFabricConnection } from "./fabric-hooks";

const endpointPattern = /^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}:(?:[1-9]\d{0,4})$/;

const schema = z
  .object({
    first_node_id: z.string().min(1, "请选择第一台节点"),
    second_node_id: z.string().min(1, "请选择第二台节点"),
    first_endpoint: z.string().regex(endpointPattern, "格式应为 IPv4:端口"),
    second_endpoint: z.string().regex(endpointPattern, "格式应为 IPv4:端口"),
    link_cidr: z.string().regex(/^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}\/31$/, "请输入 IPv4 /31，例如 10.250.0.0/31"),
    first_listen_port: z.coerce.number().int().min(1).max(65535),
    second_listen_port: z.coerce.number().int().min(1).max(65535),
    mtu: z.coerce.number().int().min(1280, "MTU 必须至少为 1280").max(9000, "MTU 不能超过 9000"),
    keepalive: z.coerce.number().int().min(0).max(3600),
  })
  .superRefine((value, context) => {
    if (value.first_node_id === value.second_node_id) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["second_node_id"], message: "请选择不同的第二台节点" });
    }
    for (const [field, valuePort] of [["first_endpoint", value.first_endpoint], ["second_endpoint", value.second_endpoint]] as const) {
      const port = Number(valuePort.split(":")[1]);
      if (port < 1 || port > 65535) context.addIssue({ code: z.ZodIssueCode.custom, path: [field], message: "端口必须是 1–65535" });
    }
  });

type Values = z.infer<typeof schema>;

function endpointFor(node: L4WayNode | undefined) {
  return node?.listen_ips[0] ? `${node.listen_ips[0]}:51820` : "";
}

function planVersion(nodes: L4WayNode[], connections: FabricConnection[]) {
  if (connections.length) return Math.max(...connections.map((connection) => connection.resource_version));
  return Math.max(0, ...nodes.map((node) => node.resource_version));
}

export function FabricConnectionDialog({
  open,
  onOpenChange,
  nodes,
  connections,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  nodes: L4WayNode[];
  connections: FabricConnection[];
}) {
  const create = useCreateFabricConnection();
  const [serverError, setServerError] = useState<string | null>(null);
  const eligibleNodes = useMemo(
    () => nodes.filter((node) => node.status === "online" && node.configured && node.enabled),
    [nodes],
  );
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      first_node_id: "",
      second_node_id: "",
      first_endpoint: "",
      second_endpoint: "",
      link_cidr: "10.250.0.0/31",
      first_listen_port: 51820,
      second_listen_port: 51820,
      mtu: 1420,
      keepalive: 25,
    },
  });
  const firstNodeID = form.watch("first_node_id");
  const secondNodeID = form.watch("second_node_id");
  const firstNode = eligibleNodes.find((node) => node.id === firstNodeID);
  const secondNode = eligibleNodes.find((node) => node.id === secondNodeID);

  useEffect(() => {
    if (!open) return;
    setServerError(null);
    form.reset({
      first_node_id: "",
      second_node_id: "",
      first_endpoint: "",
      second_endpoint: "",
      link_cidr: "10.250.0.0/31",
      first_listen_port: 51820,
      second_listen_port: 51820,
      mtu: 1420,
      keepalive: 25,
    });
  }, [form, open]);

  function chooseFirst(nodeID: string) {
    const node = eligibleNodes.find((candidate) => candidate.id === nodeID);
    form.setValue("first_node_id", nodeID, { shouldValidate: true });
    form.setValue("first_endpoint", endpointFor(node), { shouldValidate: true });
    if (secondNodeID === nodeID) form.setValue("second_node_id", "", { shouldValidate: true });
  }

  function chooseSecond(nodeID: string) {
    const node = eligibleNodes.find((candidate) => candidate.id === nodeID);
    form.setValue("second_node_id", nodeID, { shouldValidate: true });
    form.setValue("second_endpoint", endpointFor(node), { shouldValidate: true });
  }

  async function submit(values: Values) {
    setServerError(null);
    try {
      await create.mutateAsync({
        resource_version: planVersion(nodes, connections),
        first_node_id: values.first_node_id,
        second_node_id: values.second_node_id,
        first_endpoint: values.first_endpoint,
        second_endpoint: values.second_endpoint,
        first_listen_port: values.first_listen_port,
        second_listen_port: values.second_listen_port,
        link_cidr: values.link_cidr,
        mtu: values.mtu,
        persistent_keepalive_seconds: values.keepalive,
      });
      onOpenChange(false);
    } catch (error) {
      setServerError(error instanceof ApiError ? error.message : "创建节点连接失败，请稍后重试");
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>连接两台节点</DialogTitle>
          <DialogDescription>建立一条双向加密节点连接（当前使用 WireGuard），之后才能在这两个节点之间创建中转线路。</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form className="space-y-4" onSubmit={form.handleSubmit(submit)} noValidate>
            {serverError ? <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">{serverError}</p> : null}
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField control={form.control} name="first_node_id" render={({ field }) => <FormItem><FormLabel>第一台节点</FormLabel><Select value={field.value} onValueChange={chooseFirst} disabled={create.isPending}><FormControl><SelectTrigger><SelectValue placeholder="请选择节点" /></SelectTrigger></FormControl><SelectContent>{eligibleNodes.map((node) => <SelectItem key={node.id} value={node.id}>{node.id}</SelectItem>)}</SelectContent></Select><FormMessage /></FormItem>} />
              <FormField control={form.control} name="second_node_id" render={({ field }) => <FormItem><FormLabel>第二台节点</FormLabel><Select value={field.value} onValueChange={chooseSecond} disabled={create.isPending}><FormControl><SelectTrigger><SelectValue placeholder="请选择节点" /></SelectTrigger></FormControl><SelectContent>{eligibleNodes.filter((node) => node.id !== firstNodeID).map((node) => <SelectItem key={node.id} value={node.id}>{node.id}</SelectItem>)}</SelectContent></Select><FormMessage /></FormItem>} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField control={form.control} name="first_endpoint" render={({ field }) => <FormItem><FormLabel>{firstNode?.id ?? "第一台节点"} 的公网端点</FormLabel><FormControl><Input placeholder="203.0.113.10:51820" {...field} /></FormControl><FormDescription>由另一台节点连接的 IPv4:端口。</FormDescription><FormMessage /></FormItem>} />
              <FormField control={form.control} name="second_endpoint" render={({ field }) => <FormItem><FormLabel>{secondNode?.id ?? "第二台节点"} 的公网端点</FormLabel><FormControl><Input placeholder="203.0.113.20:51820" {...field} /></FormControl><FormDescription>由另一台节点连接的 IPv4:端口。</FormDescription><FormMessage /></FormItem>} />
            </div>
            <div className="rounded-lg border bg-muted/20 p-3 text-sm leading-6 text-muted-foreground">系统默认使用节点配置中的第一个公网监听 IP 预填端点。若 WireGuard 使用不同公网地址、NAT 映射或端口，请按实际网络修改。</div>
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField control={form.control} name="link_cidr" render={({ field }) => <FormItem><FormLabel>连接私网（/31）</FormLabel><FormControl><Input className="font-mono" placeholder="10.250.0.0/31" {...field} /></FormControl><FormDescription>这两个地址仅用于节点间链路，不能与已有节点连接私网重叠。</FormDescription><FormMessage /></FormItem>} />
              <div className="grid grid-cols-2 gap-3">
                <FormField control={form.control} name="first_listen_port" render={({ field }) => <FormItem><FormLabel>节点一端口</FormLabel><FormControl><Input type="number" inputMode="numeric" {...field} /></FormControl><FormMessage /></FormItem>} />
                <FormField control={form.control} name="second_listen_port" render={({ field }) => <FormItem><FormLabel>节点二端口</FormLabel><FormControl><Input type="number" inputMode="numeric" {...field} /></FormControl><FormMessage /></FormItem>} />
              </div>
            </div>
            <details className="rounded-lg border p-3">
              <summary className="cursor-pointer text-sm font-medium">高级网络参数</summary>
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <FormField control={form.control} name="mtu" render={({ field }) => <FormItem><FormLabel>MTU</FormLabel><FormControl><Input type="number" inputMode="numeric" {...field} /></FormControl><FormDescription>默认 1420。</FormDescription><FormMessage /></FormItem>} />
                <FormField control={form.control} name="keepalive" render={({ field }) => <FormItem><FormLabel>保活（秒）</FormLabel><FormControl><Input type="number" inputMode="numeric" {...field} /></FormControl><FormDescription>默认 25；0 表示关闭。</FormDescription><FormMessage /></FormItem>} />
              </div>
            </details>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={create.isPending}>取消</Button>
              <Button type="submit" disabled={create.isPending || eligibleNodes.length < 2}>{create.isPending ? "正在发布…" : "建立节点连接"}</Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

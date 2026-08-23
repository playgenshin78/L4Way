import { zodResolver } from "@hookform/resolvers/zod";
import { CheckCircle2, Copy } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ApiError } from "@/lib/api/client";
import type { Forward, ForwardCreateInput, Line, Protocol, Tenant } from "@/lib/api/types";
import { useCreateForward, useUpdateForward } from "./hooks";
import { BPS_PER_MBPS, BYTES_PER_GB } from "./schema";

const schema = z.object({
  tenant_id: z.string(),
  line_id: z.string().min(1, "请选择线路"),
  protocols: z.array(z.enum(["tcp", "udp"])).min(1, "至少选择一种协议"),
  target_address: z.string().trim().min(1, "请输入目标地址或域名"),
  target_port: z.preprocess(
    (value) => value === "" || value === undefined || (typeof value === "number" && Number.isNaN(value)) ? undefined : value,
    z.coerce.number({ required_error: "请输入目标端口", invalid_type_error: "请输入目标端口" })
      .int("目标端口应为 1–65535")
      .min(1, "目标端口应为 1–65535")
      .max(65535, "目标端口应为 1–65535"),
  ),
  manual_port: z.union([z.literal(""), z.coerce.number().int().min(1, "端口应为 1–65535").max(65535, "端口应为 1–65535")]),
  rate_limit_mbps: z.union([z.literal(""), z.coerce.number().positive("限速必须大于 0")]),
  traffic_quota_gb: z.union([z.literal(""), z.coerce.number().positive("流量配额必须大于 0")]),
  expires_at: z.string(),
  enabled: z.boolean(),
});

type Values = z.infer<typeof schema>;

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  forward: Forward | null;
  tenants: Tenant[];
  lines: Line[];
  isOwner: boolean;
}

function dateValue(iso: string | null): string {
  return iso ? iso.slice(0, 10) : "";
}

export function ForwardFormSheet({ open, onOpenChange, forward, tenants, lines, isOwner }: Props) {
  const isEdit = forward !== null;
  const create = useCreateForward();
  const update = useUpdateForward();
  const [serverError, setServerError] = useState<string | null>(null);
  const [created, setCreated] = useState<Forward | null>(null);
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      tenant_id: "owner", line_id: "", protocols: ["tcp"], target_address: "", target_port: undefined,
      manual_port: "", rate_limit_mbps: "", traffic_quota_gb: "", expires_at: "", enabled: true,
    },
  });
  const tenantID = form.watch("tenant_id");
  const lineID = form.watch("line_id");
  const selectedLine = useMemo(() => lines.find((line) => line.id === lineID) ?? null, [lineID, lines]);
  const eligibleLines = useMemo(() => {
    const creatingForTenant = tenantID !== "owner";
    return lines.filter((line) => line.allow_new_forwards || line.id === forward?.line_id).filter((line) => !creatingForTenant || line.tenant_ids?.includes(tenantID));
  }, [forward?.line_id, lines, tenantID]);
  const pending = create.isPending || update.isPending;

  useEffect(() => {
    if (!open) return;
    setServerError(null);
    setCreated(null);
    form.reset({
      tenant_id: forward?.tenant_id ?? "owner",
      line_id: forward?.line_id ?? "",
      protocols: forward?.protocols ?? ["tcp"],
      target_address: forward?.target.address ?? "",
      target_port: forward?.target.port,
      manual_port: "",
      rate_limit_mbps: forward?.rate_limit ? forward.rate_limit / BPS_PER_MBPS : "",
      traffic_quota_gb: forward?.traffic_quota_bytes ? forward.traffic_quota_bytes / BYTES_PER_GB : "",
      expires_at: dateValue(forward?.expires_at ?? null),
      enabled: forward?.enabled ?? true,
    });
  }, [form, forward, open]);

  useEffect(() => {
    if (isEdit || !lineID) return;
    if (!eligibleLines.some((line) => line.id === lineID)) form.setValue("line_id", "");
  }, [eligibleLines, form, isEdit, lineID]);

  async function copyConnection(value: string) {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      // The address remains visibly selectable if the browser blocks clipboard access.
    }
  }

  async function onSubmit(values: Values) {
    setServerError(null);
    const manualPort = values.manual_port === "" ? 0 : values.manual_port;
    const base = {
      protocols: values.protocols as Protocol[],
      target: { address: values.target_address, port: values.target_port },
      ...(isOwner
        ? {
            rate_limit: values.rate_limit_mbps === "" ? null : Math.round(values.rate_limit_mbps * BPS_PER_MBPS),
            traffic_quota_bytes: values.traffic_quota_gb === "" ? null : Math.round(values.traffic_quota_gb * BYTES_PER_GB),
            expires_at: values.expires_at ? new Date(`${values.expires_at}T23:59:59`).toISOString() : null,
            enabled: values.enabled,
          }
        : {}),
    };
    try {
      if (isEdit && forward) {
        await update.mutateAsync({
          id: forward.id,
          input: { ...base, resource_version: forward.resource_version },
        });
        onOpenChange(false);
        return;
      }
      const input: ForwardCreateInput = {
        ...base,
        tenant_id: isOwner && values.tenant_id !== "owner" ? values.tenant_id : undefined,
        line_id: values.line_id,
        auto_port: manualPort === 0,
        // The selected line owns the actual connection address and placement.
        listen: { address: "", port: manualPort },
      };
      setCreated(await create.mutateAsync(input));
    } catch (error) {
      setServerError(error instanceof ApiError ? error.message : "创建失败，请稍后重试");
    }
  }

  if (created) {
    const connection = `${created.listen.address}:${created.listen.port}`;
    return <Sheet open={open} onOpenChange={onOpenChange}><SheetContent className="flex flex-col sm:max-w-md"><SheetHeader><SheetTitle>转发已创建</SheetTitle><SheetDescription>配置正在同步，连接地址已经可以复制。</SheetDescription></SheetHeader><div className="mt-6 rounded-lg border bg-muted/30 p-4"><div className="flex items-center gap-2 font-medium"><CheckCircle2 className="size-5 text-emerald-600" aria-hidden />创建成功</div><p className="mt-4 text-sm text-muted-foreground">连接地址</p><div className="mt-1 flex items-center justify-between gap-2"><code className="min-w-0 truncate font-mono text-base">{connection}</code><Button variant="outline" size="sm" onClick={() => void copyConnection(connection)}><Copy aria-hidden />复制</Button></div><dl className="mt-4 grid gap-2 text-sm"><div className="flex justify-between gap-4"><dt className="text-muted-foreground">线路</dt><dd>{created.line_name}</dd></div><div className="flex justify-between gap-4"><dt className="text-muted-foreground">目标</dt><dd className="font-mono">{created.target.address}:{created.target.port}</dd></div><div className="flex justify-between gap-4"><dt className="text-muted-foreground">协议</dt><dd>{created.protocols.join(" / ").toUpperCase()}</dd></div></dl></div><div className="mt-auto flex justify-end gap-2 pt-6"><Button variant="outline" onClick={() => setCreated(null)}>再建一条</Button><Button onClick={() => onOpenChange(false)}>完成</Button></div></SheetContent></Sheet>;
  }

  const lineLocked = isEdit;
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex flex-col overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{isEdit ? `编辑转发 ${forward?.id}` : "新建转发"}</SheetTitle>
          <SheetDescription>选择线路、协议和目标后即可创建转发。</SheetDescription>
        </SheetHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="mt-4 flex flex-1 flex-col gap-4 pb-2" noValidate>
            {serverError ? <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">{serverError}</p> : null}
            {isOwner && !isEdit ? (
              <FormField
                control={form.control}
                name="tenant_id"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>归属</FormLabel>
                    <Select value={field.value} onValueChange={field.onChange} disabled={pending}>
                      <FormControl><SelectTrigger><SelectValue /></SelectTrigger></FormControl>
                      <SelectContent>
                        <SelectItem value="owner">管理员自用</SelectItem>
                        {tenants.map((tenant) => <SelectItem key={tenant.id} value={tenant.id}>{tenant.display_name}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    <FormDescription>管理员自用可选择全部可新建线路；选择租户后，只显示已分配给该租户的线路。</FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
            ) : null}
            <FormField
              control={form.control}
              name="line_id"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>线路</FormLabel>
                  {lineLocked ? (
                    <div className="rounded-md border bg-muted/30 px-3 py-2 text-sm">{forward?.line_name ?? "线路"}</div>
                  ) : (
                    <Select value={field.value} onValueChange={field.onChange} disabled={pending}>
                      <FormControl><SelectTrigger><SelectValue placeholder={eligibleLines.length ? "请选择线路" : "当前没有可用线路"} /></SelectTrigger></FormControl>
                      <SelectContent>{eligibleLines.map((line) => <SelectItem key={line.id} value={line.id}>{line.name}</SelectItem>)}</SelectContent>
                    </Select>
                  )}
                  <FormDescription>{isOwner && !isEdit ? "管理员自用可选择全部可新建线路；租户只能选择已分配线路。" : "线路决定你的连接地址。"}</FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="protocols"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>协议</FormLabel>
                  <div className="flex gap-4">
                    <label className="flex items-center gap-2 text-sm"><Checkbox checked={field.value.includes("tcp")} onCheckedChange={(checked) => field.onChange(checked ? [...new Set([...field.value, "tcp"])] : field.value.filter((item) => item !== "tcp"))} />TCP</label>
                    <label className="flex items-center gap-2 text-sm"><Checkbox checked={field.value.includes("udp")} onCheckedChange={(checked) => field.onChange(checked ? [...new Set([...field.value, "udp"])] : field.value.filter((item) => item !== "udp"))} />UDP</label>
                  </div>
                  <FormMessage />
                </FormItem>
              )}
            />
            <div className="grid gap-3 sm:grid-cols-[1fr_8rem]">
              <FormField control={form.control} name="target_address" render={({ field }) => <FormItem><FormLabel>目标地址或域名</FormLabel><FormControl><Input placeholder="例如 example.com 或 10.0.1.15" {...field} /></FormControl><FormMessage /></FormItem>} />
              <FormField control={form.control} name="target_port" render={({ field }) => <FormItem><FormLabel>目标端口</FormLabel><FormControl><Input type="number" inputMode="numeric" placeholder="443" {...field} value={field.value ?? ""} /></FormControl><FormMessage /></FormItem>} />
            </div>
            {isOwner && !isEdit ? (
              <details className="rounded-lg border p-3">
                <summary className="cursor-pointer text-sm font-medium">高级设置</summary>
                <div className="mt-4 space-y-4">
                  <FormField control={form.control} name="manual_port" render={({ field }) => <FormItem><FormLabel>手动指定端口</FormLabel><FormControl><Input type="number" inputMode="numeric" placeholder="留空自动分配" {...field} /></FormControl><FormDescription>{selectedLine ? `留空时从 ${selectedLine.port_start}–${selectedLine.port_end} 自动分配。` : "留空时自动分配。"}</FormDescription><FormMessage /></FormItem>} />
                  <div className="grid gap-3 sm:grid-cols-2">
                    <FormField control={form.control} name="rate_limit_mbps" render={({ field }) => <FormItem><FormLabel>限速（Mbps）</FormLabel><FormControl><Input type="number" inputMode="decimal" placeholder="不限" {...field} /></FormControl><FormMessage /></FormItem>} />
                    <FormField control={form.control} name="traffic_quota_gb" render={({ field }) => <FormItem><FormLabel>单条转发累计上限（GB）</FormLabel><FormControl><Input type="number" inputMode="decimal" placeholder="不限" {...field} /></FormControl><FormDescription>这是单条转发的累计总额，不随每月额度重置。</FormDescription><FormMessage /></FormItem>} />
                  </div>
                  <FormField control={form.control} name="expires_at" render={({ field }) => <FormItem><FormLabel>到期时间</FormLabel><FormControl><Input type="date" {...field} /></FormControl><FormMessage /></FormItem>} />
                </div>
              </details>
            ) : null}
            {isOwner && isEdit ? (
              <details className="rounded-lg border p-3">
                <summary className="cursor-pointer text-sm font-medium">高级设置</summary>
                <div className="mt-4 space-y-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <FormField control={form.control} name="rate_limit_mbps" render={({ field }) => <FormItem><FormLabel>限速（Mbps）</FormLabel><FormControl><Input type="number" inputMode="decimal" placeholder="不限" {...field} /></FormControl><FormMessage /></FormItem>} />
                    <FormField control={form.control} name="traffic_quota_gb" render={({ field }) => <FormItem><FormLabel>单条转发累计上限（GB）</FormLabel><FormControl><Input type="number" inputMode="decimal" placeholder="不限" {...field} /></FormControl><FormDescription>这是单条转发的累计总额，不随每月额度重置。</FormDescription><FormMessage /></FormItem>} />
                  </div>
                  <FormField control={form.control} name="expires_at" render={({ field }) => <FormItem><FormLabel>到期时间</FormLabel><FormControl><Input type="date" {...field} /></FormControl><FormMessage /></FormItem>} />
                </div>
              </details>
            ) : null}
            <div className="mt-auto flex justify-end gap-2 pt-4">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>取消</Button>
              <Button type="submit" disabled={pending}>{pending ? "保存中…" : isEdit ? "保存转发" : "创建转发"}</Button>
            </div>
          </form>
        </Form>
      </SheetContent>
    </Sheet>
  );
}

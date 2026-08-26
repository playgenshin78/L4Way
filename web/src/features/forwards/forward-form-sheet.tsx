import { zodResolver } from "@hookform/resolvers/zod";
import { CheckCircle2, SlidersHorizontal } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

import { BlockedHint } from "@/components/shared/action-guard";
import { CopyButton } from "@/components/shared/copy-button";
import { DescriptionItem, DescriptionList } from "@/components/shared/description-list";
import { PageBody } from "@/components/shared/layout";
import { blockedReasonText, hasAllowedAction, StatusSummary } from "@/components/shared/resource-state";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ApiError } from "@/lib/api/client";
import type { Forward, ForwardCreateInput, ForwardUpdateInput, Line, Protocol, Tenant } from "@/lib/api/types";
import { BPS_PER_MBPS, BYTES_PER_GB } from "./schema";
import { useCreateForward, useUpdateForward } from "./hooks";

const schema = z.object({
  tenant_id: z.string(),
  line_id: z.string().min(1, "请选择线路"),
  protocols: z.array(z.enum(["tcp", "udp"])).min(1, "至少选择一种协议"),
  target_address: z.string().trim().min(1, "请输入目标地址或域名"),
  target_port: z.preprocess(
    (value) => (value === "" || value === undefined || Number.isNaN(value) ? undefined : value),
    z.coerce
      .number({ required_error: "请输入目标端口", invalid_type_error: "请输入目标端口" })
      .int()
      .min(1, "目标端口应为 1–65535")
      .max(65535, "目标端口应为 1–65535"),
  ),
  entry_port: z.preprocess(
    (value) => (value === "" || value === undefined || Number.isNaN(value) ? undefined : value),
    z.coerce.number().int().min(1, "入口端口应为 1–65535").max(65535, "入口端口应为 1–65535").optional(),
  ),
  rate_limit_mbps: z.union([z.literal(""), z.coerce.number().positive("限速必须大于 0")]),
  traffic_quota_gb: z.union([z.literal(""), z.coerce.number().positive("流量配额必须大于 0")]),
  expires_at: z.string(),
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

function dateValue(value: string | null) {
  return value ? value.slice(0, 10) : "";
}

export function ForwardFormSheet({ open, onOpenChange, forward, tenants, lines, isOwner }: Props) {
  const create = useCreateForward();
  const update = useUpdateForward();
  const [serverError, setServerError] = useState<string | null>(null);
  const [created, setCreated] = useState<Forward | null>(null);
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      tenant_id: "owner",
      line_id: "",
      protocols: ["tcp"],
      target_address: "",
      target_port: undefined,
      entry_port: undefined,
      rate_limit_mbps: "",
      traffic_quota_gb: "",
      expires_at: "",
    },
  });

  const isEdit = forward !== null;
  const tenantID = form.watch("tenant_id");
  const lineID = form.watch("line_id");
  const selectedLine = useMemo(() => lines.find((line) => line.id === lineID) ?? null, [lineID, lines]);
  const eligibleLines = useMemo(
    () =>
      lines
        .filter((line) => line.id === forward?.line_id || hasAllowedAction(line, "create_forward"))
        .filter((line) => tenantID === "owner" || line.tenant_ids?.includes(tenantID)),
    [forward?.line_id, lines, tenantID],
  );
  const pending = create.isPending || update.isPending;
  const canEditDetails = Boolean(forward && forward.editable && hasAllowedAction(forward, "edit"));
  const canEditPort = Boolean(forward && forward.port_editable && hasAllowedAction(forward, "edit_port"));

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
      entry_port: forward?.access_endpoint.port,
      rate_limit_mbps: forward?.rate_limit ? forward.rate_limit / BPS_PER_MBPS : "",
      traffic_quota_gb: forward?.traffic_quota_bytes ? forward.traffic_quota_bytes / BYTES_PER_GB : "",
      expires_at: dateValue(forward?.expires_at ?? null),
    });
  }, [form, forward, open]);

  useEffect(() => {
    if (isEdit || !lineID) return;
    if (!eligibleLines.some((line) => line.id === lineID)) form.setValue("line_id", "");
  }, [eligibleLines, form, isEdit, lineID]);

  async function submit(values: Values) {
    setServerError(null);
    try {
      if (forward) {
        const input: ForwardUpdateInput = { resource_version: forward.resource_version };
        if (canEditDetails) {
          input.protocols = values.protocols as Protocol[];
          input.target = { address: values.target_address, port: values.target_port };
          if (isOwner) {
            input.rate_limit = values.rate_limit_mbps === "" ? null : Math.round(values.rate_limit_mbps * BPS_PER_MBPS);
            input.traffic_quota_bytes = values.traffic_quota_gb === "" ? null : Math.round(values.traffic_quota_gb * BYTES_PER_GB);
            input.expires_at = values.expires_at ? new Date(`${values.expires_at}T23:59:59`).toISOString() : null;
          }
        }
        if (canEditPort && values.entry_port && values.entry_port !== forward.access_endpoint.port) {
          input.listen = { port: values.entry_port };
        }
        if (Object.keys(input).length === 1) {
          onOpenChange(false);
          return;
        }
        await update.mutateAsync({ id: forward.id, input });
        onOpenChange(false);
        return;
      }

      const manualPort = isOwner ? values.entry_port ?? 0 : 0;
      const input: ForwardCreateInput = {
        tenant_id: isOwner && values.tenant_id !== "owner" ? values.tenant_id : undefined,
        line_id: values.line_id,
        protocols: values.protocols as Protocol[],
        listen: { address: "", port: manualPort },
        auto_port: manualPort === 0,
        target: { address: values.target_address, port: values.target_port },
        ...(isOwner
          ? {
              rate_limit: values.rate_limit_mbps === "" ? null : Math.round(values.rate_limit_mbps * BPS_PER_MBPS),
              traffic_quota_bytes: values.traffic_quota_gb === "" ? null : Math.round(values.traffic_quota_gb * BYTES_PER_GB),
              expires_at: values.expires_at ? new Date(`${values.expires_at}T23:59:59`).toISOString() : null,
            }
          : {}),
      };
      setCreated(await create.mutateAsync(input));
    } catch (error) {
      setServerError(error instanceof ApiError ? error.message : "提交失败，请稍后重试");
    }
  }

  if (created) {
    const endpoint = `${created.access_endpoint.address}:${created.access_endpoint.port}`;
    return (
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent className="flex h-full flex-col sm:max-w-md">
          <SheetHeader>
            <SheetTitle>转发创建请求已提交</SheetTitle>
            <SheetDescription>Controller 已接受请求；是否应用完成以状态区最终确认为准。</SheetDescription>
          </SheetHeader>

          <PageBody className="mt-section">
            <div className="rounded-xl border border-ok-line bg-ok-surface p-card text-ok-ink">
              <div className="flex items-center gap-2 text-body font-semibold">
                <CheckCircle2 className="size-4 shrink-0" aria-hidden />
                业务对象已创建
              </div>
              <p className="mt-card text-label uppercase">客户端访问地址</p>
              <div className="mt-1 flex items-center justify-between gap-2">
                <code className="min-w-0 break-all font-mono text-[1.0625rem] font-semibold tabular-nums">{endpoint}</code>
                <CopyButton text={endpoint} />
              </div>
            </div>

            <StatusSummary state={created} showNodeStatus={isOwner} />

            <section className="surface-section">
              <DescriptionList columns={1}>
                <DescriptionItem term="线路">{created.line_name}</DescriptionItem>
                <DescriptionItem term="目标地址" mono>
                  {created.target.address}:{created.target.port}
                </DescriptionItem>
                <DescriptionItem term="协议">{created.protocols.join(" / ").toUpperCase()}</DescriptionItem>
              </DescriptionList>
            </section>
          </PageBody>

          <SheetFooter className="mt-auto border-t py-4">
            <Button variant="outline" onClick={() => setCreated(null)}>
              再建一条
            </Button>
            <Button onClick={() => onOpenChange(false)}>完成</Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex h-full flex-col overflow-y-auto sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>{isEdit ? `编辑转发 ${forward.id}` : "新建转发"}</SheetTitle>
          <SheetDescription>
            {isEdit ? "运行中的转发可以修改入口端口；提交后等待配置同步。" : "选择线路、协议和目标即可，客户端访问地址由线路提供。"}
          </SheetDescription>
        </SheetHeader>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(submit)} className="mt-section flex flex-1 flex-col gap-section" noValidate>
            {serverError ? (
              <p role="alert" className="form-error">
                {serverError}
              </p>
            ) : null}

            {forward ? (
              <div className="flex flex-col gap-field">
                <StatusSummary state={forward} showNodeStatus={isOwner} />
                {!canEditDetails && !canEditPort ? (
                  <p className="rounded-lg border border-warn-line bg-warn-surface p-3 text-body-sm text-warn-ink">
                    {blockedReasonText(forward)}
                  </p>
                ) : null}
              </div>
            ) : null}

            <section className="form-section">
              <div>
                <h3 className="section-title">线路与访问入口</h3>
                <p className="section-description">线路决定客户端访问地址；转发不会看到或修改节点的本机绑定地址。</p>
              </div>

              {isOwner && !isEdit ? (
                <FormField
                  control={form.control}
                  name="tenant_id"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>归属</FormLabel>
                      <Select value={field.value} onValueChange={field.onChange} disabled={pending}>
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="owner">管理员自用</SelectItem>
                          {tenants.map((tenant) => (
                            <SelectItem key={tenant.id} value={tenant.id}>
                              {tenant.display_name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FormDescription>选择租户后，只显示已授权给该租户的线路。</FormDescription>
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
                    {isEdit ? (
                      <div className="rounded-lg border bg-muted/50 p-3">
                        <p className="text-body font-medium">{forward.line_name}</p>
                        <p className="technical-value mt-1">{forward.access_endpoint.address}</p>
                      </div>
                    ) : (
                      <Select value={field.value} onValueChange={field.onChange} disabled={pending}>
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue placeholder={eligibleLines.length ? "选择线路" : "当前没有可用线路"} />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          {eligibleLines.map((line) => (
                            <SelectItem key={line.id} value={line.id}>
                              {line.name} · {line.access_host}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                    <FormDescription>
                      {selectedLine
                        ? `客户端将访问 ${selectedLine.access_host}；端口${isOwner ? "可自动分配或手动指定" : "由系统自动分配"}。`
                        : "请选择管理员提供的线路。"}
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {isEdit ? (
                <FormField
                  control={form.control}
                  name="entry_port"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>入口端口</FormLabel>
                      <FormControl>
                        <Input type="number" inputMode="numeric" disabled={!canEditPort || pending} {...field} value={field.value ?? ""} />
                      </FormControl>
                      <FormDescription>
                        {selectedLine?.port_start && selectedLine.port_end
                          ? `可用范围 ${selectedLine.port_start}–${selectedLine.port_end}；后端会检查占用和并发修改。`
                          : canEditPort
                            ? "保存时由后端检查线路范围和端口占用。"
                            : null}
                      </FormDescription>
                      {!canEditPort ? <BlockedHint reason={blockedReasonText(forward)} /> : null}
                      <FormMessage />
                    </FormItem>
                  )}
                />
              ) : null}
            </section>

            <section className="form-section">
              <div>
                <h3 className="section-title">协议与目标</h3>
                <p className="section-description">目标是 L4Way 最终连接的服务地址。</p>
              </div>

              <FormField
                control={form.control}
                name="protocols"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>协议</FormLabel>
                    <div className="flex gap-card">
                      {(["tcp", "udp"] as Protocol[]).map((protocol) => (
                        <label key={protocol} className="flex items-center gap-2 text-body">
                          <Checkbox
                            checked={field.value.includes(protocol)}
                            disabled={isEdit && !canEditDetails}
                            onCheckedChange={(checked) =>
                              field.onChange(
                                checked
                                  ? [...new Set([...field.value, protocol])]
                                  : field.value.filter((item) => item !== protocol),
                              )
                            }
                          />
                          {protocol.toUpperCase()}
                        </label>
                      ))}
                    </div>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <div className="grid gap-field sm:grid-cols-[minmax(0,1fr)_8rem]">
                <FormField
                  control={form.control}
                  name="target_address"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>目标地址或域名</FormLabel>
                      <FormControl>
                        <Input placeholder="example.com 或 10.0.1.15" disabled={isEdit && !canEditDetails} {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="target_port"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>目标端口</FormLabel>
                      <FormControl>
                        <Input
                          type="number"
                          inputMode="numeric"
                          placeholder="443"
                          disabled={isEdit && !canEditDetails}
                          {...field}
                          value={field.value ?? ""}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
            </section>

            {isOwner ? (
              <details className="advanced-panel">
                <summary>
                  <span className="flex items-center gap-2">
                    <SlidersHorizontal className="size-4" aria-hidden />
                    高级限制
                  </span>
                  <span className="text-label normal-case text-muted-foreground">
                    限速、配额、到期时间{!isEdit ? "、手动端口" : ""}
                  </span>
                </summary>
                <div className="mt-card flex flex-col gap-field">
                  {!isEdit ? (
                    <FormField
                      control={form.control}
                      name="entry_port"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>手动指定入口端口</FormLabel>
                          <FormControl>
                            <Input type="number" inputMode="numeric" placeholder="留空自动分配" {...field} value={field.value ?? ""} />
                          </FormControl>
                          <FormDescription>
                            {selectedLine?.port_start && selectedLine.port_end
                              ? `必须位于 ${selectedLine.port_start}–${selectedLine.port_end}。`
                              : "留空时由线路自动分配。"}
                          </FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  ) : null}

                  <div className="grid gap-field sm:grid-cols-2">
                    <FormField
                      control={form.control}
                      name="rate_limit_mbps"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>限速（Mbps）</FormLabel>
                          <FormControl>
                            <Input type="number" inputMode="decimal" placeholder="不限" disabled={isEdit && !canEditDetails} {...field} />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="traffic_quota_gb"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>累计流量上限（GB）</FormLabel>
                          <FormControl>
                            <Input type="number" inputMode="decimal" placeholder="不限" disabled={isEdit && !canEditDetails} {...field} />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>

                  <FormField
                    control={form.control}
                    name="expires_at"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>到期时间</FormLabel>
                        <FormControl>
                          <Input type="date" disabled={isEdit && !canEditDetails} {...field} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>
              </details>
            ) : null}

            <SheetFooter className="sticky bottom-0 mt-auto border-t bg-popover/95 py-4 backdrop-blur">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
                取消
              </Button>
              <Button type="submit" disabled={pending || (isEdit && !canEditDetails && !canEditPort)}>
                {pending ? "提交中…" : isEdit ? "保存转发" : "创建转发"}
              </Button>
            </SheetFooter>
          </form>
        </Form>
      </SheetContent>
    </Sheet>
  );
}

import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ApiError } from "@/lib/api/client";
import type { TenantPolicy } from "@/lib/api/types";
import { useCreateTenant } from "./hooks";

const schema = z.object({
  username: z.string().regex(/^[a-z0-9_]{3,24}$/, "3-24 位小写字母、数字或下划线"),
  display_name: z.string().min(1, "请输入显示名称").max(40),
  password: z.string().min(12, "初始密码至少 12 位"),
  max_forwards: z.preprocess(
    (v) => (v === "" || v === undefined || v === null ? 0 : Number(v)),
    z.number().int().min(0).max(1_000_000),
  ),
  quota_gb: z.preprocess(
    (v) => (v === "" || v === undefined || v === null ? null : Number(v)),
    z.number().int().min(1).max(1_000_000).nullable(),
  ),
  quota_mode: z.enum(["unlimited", "lifetime", "monthly"]),
}).superRefine((value, context) => {
  if (value.quota_mode !== "unlimited" && value.quota_gb === null) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["quota_gb"], message: "请填写流量额度，或选择不限" });
  }
});

type Values = z.infer<typeof schema>;

/** 新租户的默认策略：线路决定入口，账号策略只约束业务权限。 */
function defaultPolicy(): TenantPolicy {
  return {
    allowed_protocols: ["tcp", "udp"],
    max_forwards: 5,
    ingress_rate_limit_bps: null,
    egress_rate_limit_bps: null,
    traffic_quota_bytes: 100 * 2 ** 30,
    traffic_quota_mode: "monthly",
    allow_private_targets: false,
    denied_target_cidrs: [],
  };
}

export function CreateTenantSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const create = useCreateTenant();
  const [serverError, setServerError] = useState<string | null>(null);

  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { username: "", display_name: "", password: "", max_forwards: 5, quota_gb: 100, quota_mode: "monthly" },
  });
  const quotaMode = form.watch("quota_mode");

  async function onSubmit(values: Values) {
    setServerError(null);
    const policy = defaultPolicy();
    policy.max_forwards = values.max_forwards;
    policy.traffic_quota_mode = values.quota_mode;
    policy.traffic_quota_bytes = values.quota_mode === "unlimited" ? null : values.quota_gb! * 2 ** 30;
    try {
      await create.mutateAsync({
        username: values.username,
        display_name: values.display_name,
        password: values.password,
        policy,
      });
      form.reset();
      onOpenChange(false);
    } catch (e) {
      setServerError(e instanceof ApiError ? e.message : "创建失败，请稍后重试");
    }
  }

  return (
    /*
     * 新建资源全站一种形态：右侧抽屉。
     * 这一个原来是居中弹窗，而新建转发、线路、配置节点都是抽屉——
     * 同一件事（填一张表新建一个东西）不该有两种打开方式。
     */
    <Sheet
      open={open}
      onOpenChange={(o) => {
        if (!o) form.reset();
        onOpenChange(o);
      }}
    >
      <SheetContent className="flex h-full flex-col overflow-hidden sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>创建租户</SheetTitle>
          <SheetDescription>
            创建后到“线路”分配可用线路；新租户默认只能访问公网目标，内网权限可在租户详情中开启。
          </SheetDescription>
        </SheetHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="flex min-h-0 flex-1 flex-col" noValidate>
            {/* 正文自己滚，底栏留在滚动区外才能铺满两边 */}
            <div className="mt-5 flex min-h-0 flex-1 flex-col gap-field overflow-y-auto">
            {serverError ? (
              <p role="alert" className="rounded-lg border border-danger-line bg-danger-surface px-3 py-2 text-body text-danger-ink">
                {serverError}
              </p>
            ) : null}
            <FormField
              control={form.control}
              name="username"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>登录用户名</FormLabel>
                  <FormControl>
                    <Input placeholder="例如 alice" autoComplete="off" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="display_name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>显示名称</FormLabel>
                  <FormControl>
                    <Input placeholder="例如 Acme 游戏加速" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="password"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>初始密码</FormLabel>
                  <FormControl>
                    <Input type="password" autoComplete="new-password" placeholder="至少 12 位" {...field} />
                  </FormControl>
                  <FormDescription>请通过安全渠道发送给租户，并提醒首次登录后修改</FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
            <div className="grid grid-cols-2 gap-3">
              <FormField
                control={form.control}
                name="max_forwards"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>可创建转发数上限（条，可空）</FormLabel>
                    <FormControl>
                      <Input type="number" min={0} max={1_000_000} inputMode="numeric" placeholder="不限" {...field} value={field.value === 0 ? "" : field.value} />
                    </FormControl>
                    <FormDescription>留空表示不限制。</FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="quota_mode"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>流量额度周期</FormLabel>
                    <Select value={field.value} onValueChange={field.onChange}>
                      <FormControl><SelectTrigger><SelectValue /></SelectTrigger></FormControl>
                      <SelectContent>
                        <SelectItem value="monthly">每自然月</SelectItem>
                        <SelectItem value="lifetime">累计总额</SelectItem>
                        <SelectItem value="unlimited">不限</SelectItem>
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
            {quotaMode !== "unlimited" ? (
              <FormField
                control={form.control}
                name="quota_gb"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>流量额度（GB）</FormLabel>
                    <FormControl><Input type="number" min={1} inputMode="numeric" {...field} value={field.value ?? ""} /></FormControl>
                    <FormDescription>{quotaMode === "monthly" ? "按 UTC 自然月重置；两个方向之和计入额度。" : "创建后累计计算；两个方向之和计入额度。"}</FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
            ) : <p className="text-body-sm text-muted-foreground">不限流量；仍会记录客户端→目标和目标→客户端两个方向。</p>}
            </div>

            <SheetFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={create.isPending}>
                取消
              </Button>
              <Button type="submit" disabled={create.isPending}>
                {create.isPending ? "创建中…" : "创建租户"}
              </Button>
            </SheetFooter>
          </form>
        </Form>
      </SheetContent>
    </Sheet>
  );
}

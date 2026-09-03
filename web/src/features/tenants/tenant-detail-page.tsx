import { Cable, Info, KeyRound, ShieldAlert } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router";

import { useSetBreadcrumbTail } from "@/components/layout/breadcrumb-context";
import { Callout } from "@/components/shared/callout";
import { ErrorState } from "@/components/shared/error-state";
import { PageBody } from "@/components/shared/layout";
import { PageHeader } from "@/components/shared/page-header";
import { TenantStatusBadge } from "@/components/shared/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "@/lib/api/client";
import type { TenantPolicy } from "@/lib/api/types";
import { formatDateTime } from "@/lib/utils";
import { useLines } from "@/features/tunnels/hooks";
import { useTenant, useTenantPolicy, useUpdateTenant, useUpdateTenantPolicy } from "./hooks";
import { ResetTenantPasswordDialog } from "./reset-tenant-password-dialog";

const BPS_PER_MBPS = 1_000_000;
const BYTES_PER_GB = 2 ** 30;

function isIPv4CIDR(value: string) {
  const [address, prefixLength, ...rest] = value.split("/");
  if (rest.length !== 0 || !address || !/^(?:0|[1-9]\d*)$/.test(prefixLength ?? "")) return false;
  const octets = address.split(".");
  return octets.length === 4 && Number(prefixLength) <= 32 && octets.every((octet) => /^(?:0|[1-9]\d*)$/.test(octet) && Number(octet) <= 255);
}

function parseCidrs(text: string): string[] {
  return text
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
}

function invalidCidrLines(text: string): string[] {
  return parseCidrs(text).filter((value) => !isIPv4CIDR(value));
}

export function TenantDetailPage() {
  const { id = "" } = useParams();
  const tenantQuery = useTenant(id);
  const policyQuery = useTenantPolicy(id);
  const updatePolicy = useUpdateTenantPolicy(id);
  const updateTenant = useUpdateTenant(id);
  const linesQuery = useLines();

  const tenant = tenantQuery.data;

  // 顶栏面包屑末段换成可读名称：租户 / Acme 游戏加速
  useSetBreadcrumbTail(tenant?.display_name);

  const [draft, setDraft] = useState<TenantPolicy | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [resetPasswordOpen, setResetPasswordOpen] = useState(false);

  useEffect(() => {
    if (policyQuery.data) setDraft(policyQuery.data.policy);
  }, [policyQuery.data]);

  const dirty = useMemo(
    () => draft !== null && policyQuery.data !== undefined && JSON.stringify(draft) !== JSON.stringify(policyQuery.data.policy),
    [draft, policyQuery.data],
  );

  if (policyQuery.isPending || tenantQuery.isPending) {
    return (
      <div className="space-y-4" aria-busy="true">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-64 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (policyQuery.isError || tenantQuery.isError || !draft || !tenant) {
    return <ErrorState error={policyQuery.error ?? tenantQuery.error} onRetry={() => {
      void policyQuery.refetch();
      void tenantQuery.refetch();
    }} />;
  }

  const patch = (p: Partial<TenantPolicy>) => {
    setDraft((d) => (d ? { ...d, ...p } : d));
    setSaveError(null);
  };

  function toggle<T>(list: T[], value: T, on: boolean): T[] {
    return on ? [...new Set([...list, value])] : list.filter((v) => v !== value);
  }

  const deniedCidrText = draft.denied_target_cidrs.join("\n");
  const badDenied = invalidCidrLines(deniedCidrText);
  const assignedLines = (linesQuery.data ?? []).filter((line) => line.tenant_ids?.includes(tenant.id));

  async function save() {
    if (!draft || !policyQuery.data) return;
    setSaveError(null);
    try {
      await updatePolicy.mutateAsync({ resource_version: policyQuery.data.resource_version, policy: draft });
    } catch (e) {
      if (e instanceof ApiError && e.isConflict) {
        setSaveError("数据已变化，请刷新后再编辑。");
      } else {
        setSaveError(e instanceof ApiError ? e.message : "保存失败，请稍后重试");
      }
    }
  }

  return (
    <PageBody className="pb-24">
      <PageHeader
        title={tenant.display_name}
        description={`@${tenant.username} · 创建于 ${formatDateTime(tenant.created_at)}`}
        actions={<TenantStatusBadge status={tenant.status} />}
      />

      {saveError ? (
        <p role="alert" className="flex items-center justify-between rounded-lg border border-danger-line bg-danger-surface px-3 py-2 text-body text-danger-ink">
          {saveError}
          <Button variant="outline" size="sm" onClick={() => policyQuery.refetch()}>
            刷新数据
          </Button>
        </p>
      ) : null}

      <Callout tone="info" icon={Info}>
        禁用账号、账号到期或收紧权限时，不再符合要求的转发会自动暂停；放宽权限后需由租户手动恢复。
      </Callout>

      <div className="grid gap-card lg:grid-cols-2">
        <div className="space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle>账号</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-3 rounded-lg border bg-muted/30 p-3 text-body-sm">
                <div>
                  <p className="text-muted-foreground">最近登录</p>
                  <p className="mt-1 font-medium">{tenant.last_login_at ? formatDateTime(tenant.last_login_at) : "从未登录"}</p>
                </div>
                <div>
                  <p className="text-muted-foreground">当前会话</p>
                  <p className="mt-1 font-medium">{tenant.active_sessions?.length ?? 0} 个有效会话</p>
                  {tenant.active_sessions?.[0] ? <p className="technical-value mt-0.5 text-muted-foreground">{tenant.active_sessions[0].source_ip}</p> : null}
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="tenant-expires">账号有效期</Label>
                <p className="text-body-sm text-muted-foreground">留空表示长期有效</p>
                <div className="flex gap-2">
                  <Input
                    id="tenant-expires"
                    type="date"
                    value={tenant.expires_at ? tenant.expires_at.slice(0, 10) : ""}
                    disabled={updateTenant.isPending}
                    onChange={(e) =>
                      updateTenant.mutate({
                        expires_at: e.target.value ? new Date(`${e.target.value}T23:59:59`).toISOString() : null,
                        resource_version: tenant.resource_version,
                      })
                    }
                  />
                </div>
              </div>
            </CardContent>
          </Card>

          {/*
           * 会影响线上业务的动作单独成区，和节点详情的「危险操作」同一种形态。
           * 它们原来混在账号卡里：禁用账号是一个和"账号有效期"长得一模一样的
           * 普通开关，可它一拨下去，这个租户的全部转发都会被暂停。
           */}
          <Card className="overflow-hidden border-danger-line">
            <CardHeader className="pb-3">
              <CardTitle className="text-danger-ink">危险操作</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              <div className="flex flex-col gap-3 px-card py-3.5 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="text-body font-medium">{tenant.status === "active" ? "禁用账号" : "启用账号"}</p>
                  <p className="mt-0.5 text-body-sm text-muted-foreground">
                    禁用后该租户无法登录；现有转发会自动暂停，机器同步后生效。
                  </p>
                </div>
                <div className="shrink-0">
                  <Switch
                    id="tenant-enabled"
                    aria-label={tenant.status === "active" ? "禁用账号" : "启用账号"}
                    checked={tenant.status === "active"}
                    disabled={updateTenant.isPending}
                    onCheckedChange={(v) =>
                      updateTenant.mutate({ status: v ? "active" : "disabled", resource_version: tenant.resource_version })
                    }
                  />
                </div>
              </div>
              <div className="flex flex-col gap-3 border-t border-danger-line/50 px-card py-3.5 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="text-body font-medium">重置登录密码</p>
                  <p className="mt-0.5 text-body-sm text-muted-foreground">
                    新密码立即生效，该租户的现有会话会被退出。请通过安全渠道发送给他。
                  </p>
                </div>
                <div className="shrink-0">
                  <Button type="button" variant="outline" size="sm" onClick={() => setResetPasswordOpen(true)}>
                    <KeyRound aria-hidden />
                    重置密码
                  </Button>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2"><Cable className="size-4 text-primary" aria-hidden />已分配线路</CardTitle>
            </CardHeader>
            <CardContent>
              {linesQuery.isPending ? <Skeleton className="h-10 w-full" /> : linesQuery.isError ? (
                <p className="text-body-sm text-muted-foreground">线路列表暂时无法读取。请稍后重试。</p>
              ) : assignedLines.length ? (
                <div className="space-y-2">
                  {assignedLines.map((line) => (
                    <div key={line.id} className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-body">
                      <span className="min-w-0 truncate font-medium">{line.name}</span>
                      <span className={line.allow_new_forwards ? "shrink-0 text-body-sm text-ok-ink" : "shrink-0 text-body-sm text-muted-foreground"}>
                        {line.allow_new_forwards ? "可新建" : "暂停新建"}
                      </span>
                    </div>
                  ))}
                  <Button asChild variant="link" size="sm" className="-ml-3 mt-1 px-3"><Link to="/lines">管理线路分配</Link></Button>
                </div>
              ) : (
                <div className="space-y-2">
                  <p className="text-body-sm text-muted-foreground">尚未分配线路。租户无法创建转发，但已有转发不会因此改变。</p>
                  <Button asChild variant="outline" size="sm"><Link to="/lines">前往分配线路</Link></Button>
                </div>
              )}
            </CardContent>
          </Card>

        </div>

        <div className="space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle>可用协议</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <fieldset>
                <legend className="mb-2 text-body-sm font-medium">允许的协议</legend>
                <div className="flex gap-4">
                  {(["tcp", "udp"] as const).map((p) => (
                    <label key={p} className="flex cursor-pointer items-center gap-2 text-body uppercase">
                      <Checkbox
                        checked={draft.allowed_protocols.includes(p)}
                        onCheckedChange={(v) => patch({ allowed_protocols: toggle(draft.allowed_protocols, p, v === true) })}
                        aria-label={`协议 ${p}`}
                      />
                      {p}
                    </label>
                  ))}
                </div>
              </fieldset>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle>限额</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="max-forwards">可创建转发数上限（条）</Label>
                  <Input
                    id="max-forwards"
                    type="number"
                    min={0}
                    max={1_000_000}
                    value={draft.max_forwards === 0 ? "" : draft.max_forwards}
                    placeholder="不限"
                    onChange={(e) => patch({ max_forwards: e.target.value === "" ? 0 : Number(e.target.value) })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="quota-mode">流量额度周期</Label>
                  <Select
                    value={draft.traffic_quota_mode}
                    onValueChange={(value) => {
                      const mode = value as TenantPolicy["traffic_quota_mode"];
                      patch({
                        traffic_quota_mode: mode,
                        traffic_quota_bytes: mode === "unlimited" ? null : draft.traffic_quota_bytes ?? 100 * BYTES_PER_GB,
                      });
                    }}
                  >
                    <SelectTrigger id="quota-mode"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="monthly">每自然月</SelectItem>
                      <SelectItem value="lifetime">累计总额</SelectItem>
                      <SelectItem value="unlimited">不限</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="quota-gb">{draft.traffic_quota_mode === "monthly" ? "每月额度（GB）" : "累计额度（GB）"}</Label>
                  <Input
                    id="quota-gb"
                    type="number"
                    min={1}
                    disabled={draft.traffic_quota_mode === "unlimited"}
                    value={draft.traffic_quota_bytes !== null ? Math.round(draft.traffic_quota_bytes / BYTES_PER_GB) : ""}
                    onChange={(e) =>
                      patch({ traffic_quota_bytes: e.target.value === "" ? null : Number(e.target.value) * BYTES_PER_GB })
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ingress-rate">入口带宽上限（Mbps）</Label>
                  <Input
                    id="ingress-rate"
                    type="number"
                    min={1}
                    value={draft.ingress_rate_limit_bps !== null ? draft.ingress_rate_limit_bps / BPS_PER_MBPS : ""}
                    onChange={(e) =>
                      patch({ ingress_rate_limit_bps: e.target.value === "" ? null : Number(e.target.value) * BPS_PER_MBPS })
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="egress-rate">出口带宽上限（Mbps）</Label>
                  <Input
                    id="egress-rate"
                    type="number"
                    min={1}
                    value={draft.egress_rate_limit_bps !== null ? draft.egress_rate_limit_bps / BPS_PER_MBPS : ""}
                    onChange={(e) =>
                      patch({ egress_rate_limit_bps: e.target.value === "" ? null : Number(e.target.value) * BPS_PER_MBPS })
                    }
                  />
                </div>
              </div>
              <p className="text-body-sm text-muted-foreground">
                {draft.traffic_quota_mode === "monthly"
                  ? "流量按客户端→目标与目标→客户端两个方向之和计算，每月按 UTC 自然月重置；额度用完后该账号下的转发会暂停，下月自动恢复。"
                  : draft.traffic_quota_mode === "lifetime"
                    ? "流量按两个方向之和累计，不会自动重置；达到后需要管理员确认才能恢复转发。"
                    : "不限流量；系统仍完整记录客户端→目标与目标→客户端两个方向。"}
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle>目标地址限制</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <label className="flex cursor-pointer items-start gap-3 rounded-lg border p-3">
                <Checkbox
                  checked={draft.allow_private_targets}
                  onCheckedChange={(checked) => patch({ allow_private_targets: checked === true })}
                  aria-label="允许访问内网目标"
                />
                <span className="space-y-1">
                  <span className="block text-body-sm font-medium">允许访问内网目标</span>
                  <span className="block text-body-sm text-muted-foreground">
                    仅在该租户确实需要访问 10/8、172.16/12 或 192.168/16 服务时开启。
                  </span>
                </span>
              </label>
              <div className="space-y-1.5">
                <Label htmlFor="denied-cidrs">禁止的目标网段</Label>
                <Textarea
                  id="denied-cidrs"
                  value={deniedCidrText}
                  onChange={(e) => patch({ denied_target_cidrs: parseCidrs(e.target.value) })}
                  rows={3}
                  className="font-mono text-body-sm"
                  placeholder={"10.255.0.0/16"}
                />
                {badDenied.length > 0 ? <p className="text-body-sm text-danger-ink">格式不正确：{badDenied.join("、")}</p> : null}
              </div>
              <p className="flex items-start gap-1.5 text-body-sm text-muted-foreground">
                <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warn-ink" aria-hidden />
                平台始终阻止回环、链路本地、多播和保留地址。禁止网段优先于上面的开关；留空表示不再追加黑名单。
              </p>
            </CardContent>
          </Card>
        </div>
      </div>

      {/*
       * 吸底条浮在正文上方，所以正文末尾必须留出它的高度（约 56px + 间距），
       * 否则不管怎么滚，最后一个字段永远有一截压在条下面。
       */}
      <div className="sticky bottom-4 mt-6 flex justify-end">
        <div className="flex items-center gap-2 rounded-xl border bg-card p-2 shadow-overlay">
          {dirty ? <span className="px-2 text-body-sm text-muted-foreground">有未保存的修改</span> : null}
          <Button
            variant="outline"
            size="sm"
            disabled={!dirty || updatePolicy.isPending}
            onClick={() => {
              setDraft(policyQuery.data.policy);
              setSaveError(null);
            }}
          >
            放弃修改
          </Button>
          <Button
            size="sm"
            disabled={!dirty || badDenied.length > 0 || updatePolicy.isPending}
            onClick={save}
          >
            {updatePolicy.isPending ? "保存中…" : "保存设置"}
          </Button>
        </div>
      </div>
      <ResetTenantPasswordDialog tenant={tenant} open={resetPasswordOpen} onOpenChange={setResetPasswordOpen} />
    </PageBody>
  );
}

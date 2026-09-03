import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Radio, Save } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { Callout } from "@/components/shared/callout";
import { ErrorState } from "@/components/shared/error-state";
import { StatusDot } from "@/components/shared/resource-state";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api/client";
import { getSystemSettings, updateSystemSettings } from "@/lib/api/system";
import type { SystemSettings } from "@/lib/api/types";

/** 表单里的值全是字符串：数字输入框清空时 value 是 ""，用 number 存会变成 NaN */
interface Draft {
  ip: string;
  enrollPort: string;
  controlPort: string;
  releaseKey: string;
  auditDays: string;
  usageDays: string;
}

function draftFrom(settings: SystemSettings): Draft {
  return {
    ip: settings.node_public_ip,
    enrollPort: settings.node_enroll_port ? String(settings.node_enroll_port) : "",
    controlPort: settings.node_control_port ? String(settings.node_control_port) : "",
    releaseKey: settings.node_release_signing_public_key,
    auditDays: String(settings.audit_retention_days),
    usageDays: String(settings.usage_retention_days),
  };
}

function sameDraft(first: Draft, second: Draft) {
  return (Object.keys(first) as Array<keyof Draft>).every((key) => first[key] === second[key]);
}

function Field({
  id,
  label,
  description,
  children,
}: {
  id: string;
  label: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="min-w-0">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {description ? <p className="mt-1 text-body-sm text-muted-foreground">{description}</p> : null}
    </div>
  );
}

/**
 * 节点接入地址与数据保留期。
 *
 * 这两块以前都只活在 systemd 的 env 文件里：装完想改就得重跑安装器，
 * 而「先把 Controller 装上、过几天再接节点」恰恰是最常见的用法。
 */
export function NodeAccessCard() {
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: ["system", "settings"], queryFn: getSystemSettings });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (settings.data && draft === null) setDraft(draftFrom(settings.data));
  }, [draft, settings.data]);

  const save = useMutation({
    mutationFn: updateSystemSettings,
    onSuccess: (result) => {
      queryClient.setQueryData(["system", "settings"], result);
      // 接入地址变了会改到安装命令和平台状态，两处都要重取
      void queryClient.invalidateQueries({ queryKey: ["system", "status"] });
      setDraft(draftFrom(result));
      setError(null);
      toast.success("设置已保存");
    },
    onError: (cause: Error) => setError(cause instanceof ApiError ? cause.message : "保存失败，请稍后重试"),
  });

  if (settings.isPending || draft === null) {
    return <Skeleton className="h-72 w-full" />;
  }
  if (settings.isError) {
    return (
      <Card>
        <CardContent className="p-card">
          <ErrorState error={settings.error} onRetry={() => settings.refetch()} />
        </CardContent>
      </Card>
    );
  }

  const current = settings.data;
  const dirty = !sameDraft(draft, draftFrom(current));
  const addressChanged =
    draft.ip !== current.node_public_ip ||
    draft.enrollPort !== String(current.node_enroll_port) ||
    draft.controlPort !== String(current.node_control_port);

  function submit() {
    setError(null);
    save.mutate({
      node_public_ip: draft!.ip.trim(),
      node_enroll_port: Number(draft!.enrollPort),
      node_control_port: Number(draft!.controlPort),
      node_release_signing_public_key: draft!.releaseKey.trim(),
      audit_retention_days: Number(draft!.auditDays || 0),
      usage_retention_days: Number(draft!.usageDays || 0),
    });
  }

  function set(key: keyof Draft, value: string) {
    setDraft((previous) => (previous ? { ...previous, [key]: value } : previous));
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Radio className="size-4 text-primary" aria-hidden />
          节点接入
        </CardTitle>
        <CardDescription>
          Agent 用这个地址找 Controller。改完之后新地址会随配置下发给已接入的机器，它们确认后自动改用新地址。
        </CardDescription>
      </CardHeader>
      <CardContent className="pt-0">
        <div className="flex flex-col gap-field">
          {error ? (
            <p role="alert" className="form-error">
              {error}
            </p>
          ) : null}

          {!current.configured ? (
            <Callout tone="warn" title="还没有配置接入地址">
              填好之后才能生成节点安装命令。
            </Callout>
          ) : null}

          <div className="grid gap-field sm:grid-cols-[2fr_1fr_1fr]">
            <Field
              id="node-public-ip"
              label="节点接入 IP"
              description="只填 IPv4，不支持域名"
            >
              <Input
                id="node-public-ip"
                className="mt-1.5 font-mono"
                inputMode="decimal"
                placeholder="203.0.113.10"
                value={draft.ip}
                onChange={(event) => set("ip", event.target.value)}
                disabled={save.isPending}
              />
            </Field>
            <Field id="node-enroll-port" label="接入端口">
              <Input
                id="node-enroll-port"
                className="mt-1.5 font-mono"
                type="number"
                min={1}
                max={65535}
                inputMode="numeric"
                value={draft.enrollPort}
                onChange={(event) => set("enrollPort", event.target.value)}
                disabled={save.isPending}
              />
            </Field>
            <Field id="node-control-port" label="控制端口">
              <Input
                id="node-control-port"
                className="mt-1.5 font-mono"
                type="number"
                min={1}
                max={65535}
                inputMode="numeric"
                value={draft.controlPort}
                onChange={(event) => set("controlPort", event.target.value)}
                disabled={save.isPending}
              />
            </Field>
          </div>

          {/*
           * 只在真要改地址时才出现这段警告：常驻的免责声明没人会读，
           * 而这件事的后果恰恰需要在按下保存之前被看见。
           */}
          {addressChanged && current.configured ? (
            <Callout tone="warn" icon={AlertTriangle} title="改地址会影响已经接入的机器">
              在线的机器会收到新地址并自动切换。当时离线的机器收不到，它醒来后仍然会连旧地址——
              所以旧地址的监听先别停，等下面的清单空了再停。
            </Callout>
          ) : null}

          {current.pending_nodes.length ? (
            <div className="rounded-lg border border-warn-line bg-warn-surface p-3">
              <p className="text-body-sm font-medium text-warn-ink">
                还有 {current.pending_nodes.length} 台机器没确认新地址
              </p>
              {/*
                * 必须写出它「现在在用哪个地址」。只说"未确认"等于把人晾在那儿：
                * 那台机器到底还连不连得上、连的是哪儿，是决定敢不敢停旧监听的
                * 唯一依据。
                */}
              <ul className="mt-2 flex flex-col gap-1.5">
                {current.pending_nodes.map((node) => (
                  <li key={node.node_id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-body-sm">
                    <StatusDot tone={node.online ? "info" : "danger"} />
                    <span className="technical-value">{node.node_id}</span>
                    <span className="text-muted-foreground">
                      {node.online ? "在线，正在下发" : "离线，重新连上后才会收到"}
                    </span>
                    <span className="basis-full pl-4 text-label normal-case text-muted-foreground">
                      当前使用：
                      <span className="technical-value">
                        {node.current_address ? node.current_address : "安装时写入的出厂地址"}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <Field
            id="release-key"
            label="发行签名公钥"
            description="节点安装和网页升级都用它验签。留空表示沿用 Controller 身份派生的默认公钥。"
          >
            <Input
              id="release-key"
              className="mt-1.5 font-mono"
              placeholder="base64 Ed25519 公钥"
              value={draft.releaseKey}
              onChange={(event) => set("releaseKey", event.target.value)}
              disabled={save.isPending}
            />
          </Field>

          <div className="grid gap-field sm:grid-cols-2">
            <Field
              id="audit-retention"
              label="审计保留天数"
              description="0 表示永久保留。超期的审计记录每小时清理一次。"
            >
              <Input
                id="audit-retention"
                className="mt-1.5 font-mono"
                type="number"
                min={0}
                max={3650}
                inputMode="numeric"
                value={draft.auditDays}
                onChange={(event) => set("auditDays", event.target.value)}
                disabled={save.isPending}
              />
            </Field>
            <Field
              id="usage-retention"
              label="流量明细保留天数"
              description="只清按天的明细，历史累计总量不受影响。0 表示永久保留。"
            >
              <Input
                id="usage-retention"
                className="mt-1.5 font-mono"
                type="number"
                min={0}
                max={3650}
                inputMode="numeric"
                value={draft.usageDays}
                onChange={(event) => set("usageDays", event.target.value)}
                disabled={save.isPending}
              />
            </Field>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-body-sm text-muted-foreground">{dirty ? "有未保存修改" : "所有改动都已保存"}</p>
            <div className="flex gap-2">
              {dirty ? (
                <Button variant="outline" size="sm" onClick={() => setDraft(draftFrom(current))} disabled={save.isPending}>
                  撤销修改
                </Button>
              ) : null}
              <Button size="sm" onClick={submit} disabled={!dirty || save.isPending}>
                <Save aria-hidden />
                {save.isPending ? "保存中…" : "保存设置"}
              </Button>
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

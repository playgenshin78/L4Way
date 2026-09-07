import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Archive, Cable, ChevronRight, Database, Download, ExternalLink, Network, Route, Server, ShieldCheck, Users } from "lucide-react";
import { Link } from "react-router";
import { toast } from "sonner";

import { ErrorState } from "@/components/shared/error-state";
import { PageBody } from "@/components/shared/layout";
import { PageHeader } from "@/components/shared/page-header";
import { StatusDot } from "@/components/shared/resource-state";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { createBackup, downloadBackup, getSystemStatus } from "@/lib/api/system";
import { formatBytes, formatDateTime, formatDuration } from "@/lib/utils";
import { NodeAccessCard } from "./node-access-card";

/**
 * 状态条上的一格：一个标签、一行值。
 * 值可以是版本号这种事实，也可以是圆点加一个词的状态。
 */
function StatusField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 px-card py-3">
      <dt className="field-label">{label}</dt>
      <dd className="mt-1 flex min-w-0 items-center gap-2 text-body-sm font-medium">{children}</dd>
    </div>
  );
}

/**
 * 就绪与否只有两种结果，说清楚哪一种就够了。
 * 原来「已配置」的情况下还跟着一句「接入地址和签名材料已配置，可生成一次性安装命令」——
 * 一切正常时没人需要读这句话；不正常时才需要知道怎么办，那句留在下面的告警里。
 */
function ReadyState({ ready, notReady }: { ready: boolean; notReady: string }) {
  return (
    <>
      <StatusDot tone={ready ? "ok" : "warn"} />
      {ready ? "已配置" : notReady}
    </>
  );
}

const configurationLinks = [
  { to: "/nodes", icon: Server, title: "机器与 Agent", description: "机器地址、协议策略、节点连接和维护操作", linkLabel: "节点" },
  { to: "/lines", icon: Cable, title: "入口与端口池", description: "客户端访问地址、节点接收地址、端口范围和租户授权", linkLabel: "线路" },
  { to: "/forwards", icon: Route, title: "转发规则", description: "入口端口、协议、目标地址、暂停与删除", linkLabel: "转发" },
  { to: "/tenants", icon: Users, title: "租户策略", description: "账号、权限、限额、有效期和可用线路", linkLabel: "租户" },
] as const;

export function SettingsPage() {
  const queryClient = useQueryClient();
  const status = useQuery({ queryKey: ["system", "status"], queryFn: getSystemStatus });
  const create = useMutation({
    mutationFn: createBackup,
    onSuccess: () => {
      toast.success("备份已创建");
      void queryClient.invalidateQueries({ queryKey: ["system", "status"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const download = useMutation({
    mutationFn: downloadBackup,
    onSuccess: (result) => {
      const objectURL = URL.createObjectURL(result.blob);
      const anchor = document.createElement("a");
      anchor.href = objectURL;
      anchor.download = result.filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectURL), 0);
      toast.success("备份已开始下载");
    },
    onError: (error: Error) => toast.error(error.message),
  });

  return (
    <PageBody>
      <PageHeader title="系统设置" query={status} />

      {status.isPending ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <Skeleton className="h-64 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      ) : status.isError && !status.data ? (
        <ErrorState error={status.error} onRetry={() => status.refetch()} />
      ) : (
        <div className="space-y-5">
          {/* 竖着排。状态条有六格，塞进半栏时「最低 Agent 版本」会折成三行 */}
          <div className="space-y-4">
            <Card>
              <CardHeader className="flex-row items-center justify-between space-y-0 pb-0">
                <CardTitle className="flex items-center gap-2"><ShieldCheck className="size-4 text-primary" aria-hidden />平台状态</CardTitle>
              </CardHeader>
              <CardContent className="pt-3">
                {/* 六个事实排成一条，而不是四个字段加两块各带一句说明的面板 */}
                <dl className="flex flex-col divide-y rounded-xl border sm:flex-row sm:divide-x sm:divide-y-0 [&>div]:flex-1">
                  <StatusField label="Controller 版本"><span className="technical-value">{status.data.controller_version}</span></StatusField>
                  <StatusField label="最低 Agent 版本">
                    <span className="technical-value">{status.data.agent_min_version && status.data.agent_min_version !== "dev" ? status.data.agent_min_version : "未限定"}</span>
                  </StatusField>
                  <StatusField label="运行时间">{formatDuration(status.data.uptime_seconds)}</StatusField>
                  <StatusField label="节点在线"><span className="tabular-nums">{status.data.nodes_online} / {status.data.nodes_total}</span></StatusField>
                  <StatusField label="节点接入"><ReadyState ready={status.data.node_install_configured} notReady="未配置" /></StatusField>
                  <StatusField label="签名发行包"><ReadyState ready={status.data.signed_release_configured} notReady="未配置" /></StatusField>
                </dl>

                {!status.data.node_install_configured ? (
                  <p className="mt-field text-body-sm text-warn-ink">节点接入未配置，现在无法安全生成安装命令。</p>
                ) : null}
                {!status.data.signed_release_configured ? (
                  <p className="mt-field text-body-sm text-warn-ink">发行公钥未配置，节点安装和升级会被阻止。</p>
                ) : null}

                {(status.data.nodes_upgrade_required > 0 || status.data.cleanup_tasks_pending > 0) ? (
                  <div className="mt-field flex flex-wrap items-center gap-x-5 gap-y-2 text-body-sm">
                    {status.data.nodes_upgrade_required > 0 ? (
                      <span className="flex items-center gap-2"><StatusDot tone="danger" />{status.data.nodes_upgrade_required} 台节点需要升级</span>
                    ) : null}
                    {status.data.cleanup_tasks_pending > 0 ? (
                      <span className="flex items-center gap-2"><StatusDot tone="warn" />{status.data.cleanup_tasks_pending} 个后台清理任务</span>
                    ) : null}
                    <Button asChild variant="ghost" size="sm" className="ml-auto"><Link to="/operations">查看操作记录<ExternalLink aria-hidden /></Link></Button>
                  </div>
                ) : null}
              </CardContent>
            </Card>

            <NodeAccessCard />

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2"><Database className="size-4 text-primary" aria-hidden />数据备份</CardTitle>
              </CardHeader>
              <CardContent>
                {/* 和平台状态同一条语法的状态带，右边跟着这张卡的两个动作 */}
                <div className="flex flex-col gap-field lg:flex-row lg:items-center">
                  <dl className="flex flex-1 flex-col divide-y rounded-xl border sm:flex-row sm:divide-x sm:divide-y-0 [&>div]:flex-1">
                    <StatusField label="数据库">
                      <StatusDot tone={status.data.sqlite.healthy ? "ok" : "danger"} />
                      {status.data.sqlite.healthy ? "正常" : "异常"}
                    </StatusField>
                    <StatusField label="数据库大小"><span className="technical-value">{formatBytes(status.data.sqlite.size_bytes)}</span></StatusField>
                    <StatusField label="写入日志">{status.data.sqlite.wal_enabled ? "已开启" : "未开启"}</StatusField>
                    <StatusField label="最近备份">
                      {status.data.backup_configured ? (status.data.last_backup_at ? formatDateTime(status.data.last_backup_at) : "尚未创建") : "未配置目录"}
                    </StatusField>
                  </dl>
                  {/* 按钮取自然宽度：撑满半栏的「创建备份」有 740px 宽，像一条横幅 */}
                  <div className="flex shrink-0 flex-wrap gap-inline">
                    <Button onClick={() => create.mutate()} disabled={create.isPending || !status.data.backup_configured} title={!status.data.backup_configured ? "Controller 未配置备份目录" : undefined}><Archive aria-hidden />{create.isPending ? "正在创建…" : "创建备份"}</Button>
                    <Button variant="outline" onClick={() => download.mutate()} disabled={download.isPending || !status.data.last_backup_at || !status.data.backup_configured} title={!status.data.last_backup_at ? "还没有可下载的备份" : undefined}><Download aria-hidden />{download.isPending ? "正在下载…" : "下载最近备份"}</Button>
                  </div>
                </div>
                <p className="mt-field text-body-sm text-muted-foreground">
                  {status.data.backup_configured
                    ? "备份里是服务端保存的配置、账号和身份密钥，不含节点上的临时运行状态。恢复之前需要先停掉 L4Way Controller。"
                    : "请在 Controller 启动参数中配置 management-backup-directory 后再使用备份功能。"}
                </p>
              </CardContent>
            </Card>
          </div>

          {/*
           * 「配置在哪里」是原型里就有的一块，作用是回答「这台机器的协议策略该去哪儿改」。
           * 但它不该长成四块瓷砖跟侧边栏抢注意力——按原型排成列表行：
           * 左边说的是配置项，右边才是那个页面的名字。
           */}
          <Card aria-labelledby="configuration-location-title">
            <CardHeader className="pb-2">
              <CardTitle id="configuration-location-title" className="flex items-center gap-2">
                <Network className="size-4 text-primary" aria-hidden />
                配置在哪里
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-0">
              <ul className="divide-y">
                {configurationLinks.map((item) => (
                  <li key={item.to}>
                    <Link
                      to={item.to}
                      className="group flex items-center gap-4 rounded-md py-3 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <item.icon className="size-4 shrink-0 text-muted-foreground group-hover:text-primary" aria-hidden />
                      <span className="w-40 shrink-0 text-body-sm font-medium">{item.title}</span>
                      <span className="min-w-0 flex-1 truncate text-body-sm text-muted-foreground">{item.description}</span>
                      <span className="flex shrink-0 items-center gap-1 text-body-sm text-primary-ink group-hover:underline">
                        {item.linkLabel}
                        <ChevronRight className="size-4" aria-hidden />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </div>
      )}
    </PageBody>
  );
}

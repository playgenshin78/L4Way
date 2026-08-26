import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, Cable, CheckCircle2, Database, Download, ExternalLink, Network, Route, Server, ShieldAlert, ShieldCheck, Users } from "lucide-react";
import { Link } from "react-router";
import { toast } from "sonner";

import { ErrorState } from "@/components/shared/error-state";
import { PageBody } from "@/components/shared/layout";
import { PageHeader } from "@/components/shared/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { createBackup, downloadBackup, getSystemStatus } from "@/lib/api/system";
import { formatBytes, formatDateTime, formatDuration } from "@/lib/utils";

function ReadinessRow({ ready, label, detail }: { ready: boolean; label: string; detail: string }) {
  return (
    <div className="flex items-start gap-3 rounded-lg border bg-muted/15 p-3">
      {ready ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-ok-ink" aria-hidden /> : <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warn-ink" aria-hidden />}
      <div className="min-w-0">
        <p className="text-body-sm font-medium">{label}</p>
        <p className="mt-0.5 text-body-sm text-muted-foreground">{detail}</p>
      </div>
    </div>
  );
}

const configurationLinks = [
  { to: "/nodes", icon: Server, title: "节点与 Agent", description: "机器地址、协议策略、节点连接和维护操作" },
  { to: "/lines", icon: Cable, title: "线路", description: "客户端访问地址、节点接收地址、端口池和租户授权" },
  { to: "/forwards", icon: Route, title: "转发", description: "入口端口、协议、目标、暂停与删除" },
  { to: "/tenants", icon: Users, title: "租户", description: "账号、权限、限额、有效期和可用线路" },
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
      <PageHeader title="系统设置" description="这里只管平台整体状态和数据备份。节点、线路、转发和租户各自的设置在它们自己的页面里。" />

      {status.isPending ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <Skeleton className="h-64 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      ) : status.isError ? (
        <ErrorState error={status.error} onRetry={() => status.refetch()} />
      ) : (
        <div className="space-y-5">
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2"><ShieldCheck className="size-4 text-primary" aria-hidden />平台状态</CardTitle>
                <CardDescription>服务端版本、节点兼容性，以及能否生成安装命令。</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <dl className="grid gap-3 text-body sm:grid-cols-2">
                  <div><dt className="field-label">Controller 版本</dt><dd className="technical-value mt-1">{status.data.controller_version}</dd></div>
                  <div><dt className="field-label">最低 Agent 版本</dt><dd className="technical-value mt-1">{status.data.agent_min_version && status.data.agent_min_version !== "dev" ? status.data.agent_min_version : "未限定"}</dd></div>
                  <div><dt className="field-label">运行时间</dt><dd className="mt-1 text-body-sm font-medium">{formatDuration(status.data.uptime_seconds)}</dd></div>
                  <div><dt className="field-label">节点在线</dt><dd className="mt-1 text-body-sm font-medium tabular-nums">{status.data.nodes_online} / {status.data.nodes_total}</dd></div>
                </dl>
                <div className="grid gap-2">
                  <ReadinessRow ready={status.data.node_install_configured} label="节点接入" detail={status.data.node_install_configured ? "接入地址和签名材料已配置，可生成一次性安装命令。" : "当前无法安全生成安装命令，请检查 Controller 的节点接入配置。"} />
                  <ReadinessRow ready={status.data.signed_release_configured} label="签名发行包" detail={status.data.signed_release_configured ? "Agent 安装与升级可验证发行签名。" : "发行公钥尚未配置，节点安装或升级会被阻止。"} />
                </div>
                {(status.data.nodes_upgrade_required > 0 || status.data.cleanup_tasks_pending > 0) ? (
                  <div className="flex flex-wrap gap-2 border-t pt-4">
                    {status.data.nodes_upgrade_required > 0 ? <Badge variant="destructive">{status.data.nodes_upgrade_required} 台节点需要升级</Badge> : null}
                    {status.data.cleanup_tasks_pending > 0 ? <Badge variant="warning">{status.data.cleanup_tasks_pending} 个后台清理任务</Badge> : null}
                    <Button asChild variant="ghost" size="sm"><Link to="/operations">查看操作记录<ExternalLink aria-hidden /></Link></Button>
                  </div>
                ) : null}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2"><Database className="size-4 text-primary" aria-hidden />数据备份</CardTitle>
                <CardDescription>备份服务端保存的全部配置。节点上的临时运行状态不属于配置，不会被备进去。</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/15 p-3">
                  <Badge variant={status.data.sqlite.healthy ? "success" : "destructive"}>
                    {status.data.sqlite.healthy ? <><CheckCircle2 className="mr-1 size-3" aria-hidden />SQLite 正常</> : "SQLite 异常"}
                  </Badge>
                  <span className="technical-value text-body-sm">{formatBytes(status.data.sqlite.size_bytes)}</span>
                </div>
                <dl className="mt-4 space-y-2 text-body">
                  <div className="flex justify-between gap-4"><dt className="text-muted-foreground">写入日志</dt><dd>{status.data.sqlite.wal_enabled ? "已开启" : "未开启"}</dd></div>
                  <div className="flex justify-between gap-4"><dt className="text-muted-foreground">最近备份</dt><dd className="text-right">{status.data.backup_configured ? status.data.last_backup_at ? formatDateTime(status.data.last_backup_at) : "尚未创建" : "未配置目录"}</dd></div>
                </dl>
                <div className="mt-5 grid gap-2 sm:grid-cols-2">
                  <Button onClick={() => create.mutate()} disabled={create.isPending || !status.data.backup_configured} title={!status.data.backup_configured ? "Controller 未配置备份目录" : undefined}><Archive aria-hidden />{create.isPending ? "正在创建…" : "创建备份"}</Button>
                  <Button variant="outline" onClick={() => download.mutate()} disabled={download.isPending || !status.data.last_backup_at || !status.data.backup_configured} title={!status.data.last_backup_at ? "还没有可下载的备份" : undefined}><Download aria-hidden />{download.isPending ? "正在下载…" : "下载最近备份"}</Button>
                </div>
                <p className="mt-3 text-body-sm text-muted-foreground">
                  {status.data.backup_configured ? "备份里含配置、账号和身份密钥。恢复之前需要先停掉 L4Way Controller。" : "请在 Controller 启动参数中配置 management-backup-directory 后再使用备份功能。"}
                </p>
              </CardContent>
            </Card>
          </div>

          <section className="surface-section p-4 sm:p-5" aria-labelledby="configuration-location-title">
            <div className="flex items-start gap-3">
              <div className="rounded-lg bg-primary/10 p-2 text-primary"><Network className="size-4" aria-hidden /></div>
              <div><h2 id="configuration-location-title" className="section-title">想改的配置在哪里？</h2><p className="section-description">每类设置都在它自己的页面里，这里不重复放一份。</p></div>
            </div>
            <div className="mt-4 grid gap-2 md:grid-cols-2">
              {configurationLinks.map((item) => (
                <Link key={item.to} to={item.to} className="group flex items-start gap-3 rounded-lg border p-3 transition-colors hover:border-primary-line hover:bg-primary-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <item.icon className="mt-0.5 size-4 shrink-0 text-muted-foreground group-hover:text-primary" aria-hidden />
                  <span className="min-w-0"><span className="block text-body-sm font-medium">{item.title}</span><span className="mt-0.5 block text-body-sm text-muted-foreground">{item.description}</span></span>
                  <ExternalLink className="ml-auto mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                </Link>
              ))}
            </div>
          </section>
        </div>
      )}
    </PageBody>
  );
}

import { ChevronDown, RefreshCw, ShieldAlert, Terminal, Timer } from "lucide-react";
import { useEffect, useState } from "react";

import { CopyButton } from "@/components/shared/copy-button";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ApiError } from "@/lib/api/client";
import type { InstallCommand } from "@/lib/api/types";
import { formatCountdown, useCountdownSeconds } from "@/lib/hooks/use-countdown";
import { useInstallCommand } from "./hooks";

const TTL_OPTIONS = [{ label: "15 分钟", seconds: 900 }, { label: "30 分钟", seconds: 1800 }, { label: "1 小时", seconds: 3600 }, { label: "6 小时", seconds: 21600 }];

export function InstallCommandDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [nodeId, setNodeId] = useState("");
  const [ttl, setTtl] = useState(900);
  const [formError, setFormError] = useState<string | null>(null);
  const [command, setCommand] = useState<InstallCommand | null>(null);
  const install = useInstallCommand();
  const secondsLeft = useCountdownSeconds(command?.expires_at);
  const expired = command !== null && secondsLeft <= 0;

  useEffect(() => {
    if (!open) return;
    setNodeId("");
    setTtl(900);
    setFormError(null);
    setCommand(null);
  }, [open]);

  async function generate(node = nodeId.trim()) {
    setFormError(null);
    try {
      setCommand(await install.mutateAsync({ node_id: node, token_ttl_seconds: ttl }));
    } catch (error) {
      setFormError(error instanceof ApiError ? error.message : "生成失败，请稍后重试");
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
        {!command ? <>
          <DialogHeader><DialogTitle>添加节点</DialogTitle><DialogDescription>生成一条短时、一次性的 Linux 安装命令。</DialogDescription></DialogHeader>
          <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); void generate(); }}>
            {formError ? <p role="alert" className="form-error">{formError}</p> : null}
            <div><Label htmlFor="node-id">节点名称</Label><Input id="node-id" className="mt-1.5" value={nodeId} onChange={(event) => setNodeId(event.target.value)} placeholder="例如 hk-edge-01" pattern="[a-z0-9][a-z0-9-]{1,30}" title="2-31 位小写字母、数字或短横线" required /><p className="mt-1 text-xs leading-5 text-muted-foreground">2–31 位小写字母、数字或短横线；接入后作为机器的稳定标识。</p></div>
            <div><Label htmlFor="token-ttl">安装命令有效期</Label><Select value={String(ttl)} onValueChange={(value) => setTtl(Number(value))}><SelectTrigger id="token-ttl" className="mt-1.5"><SelectValue /></SelectTrigger><SelectContent>{TTL_OPTIONS.map((option) => <SelectItem key={option.seconds} value={String(option.seconds)}>{option.label}</SelectItem>)}</SelectContent></Select><p className="mt-1 text-xs leading-5 text-muted-foreground">一次性 token 使用后立即失效；未使用时会在所选时间后过期。</p></div>
            <DialogFooter><Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={install.isPending}>取消</Button><Button type="submit" disabled={install.isPending}>{install.isPending ? "生成中…" : "生成安装命令"}</Button></DialogFooter>
          </form>
        </> : <>
          <DialogHeader><DialogTitle>在「{command.node_id}」上安装 Agent</DialogTitle><DialogDescription>默认只显示一行摘要；复制后到 Linux 节点终端执行。</DialogDescription></DialogHeader>
          {formError ? <p role="alert" className="form-error">{formError}</p> : null}
          <div className="space-y-3">
            <div className="flex flex-col gap-3 rounded-xl border bg-muted/20 p-3 sm:flex-row sm:items-center">
              <div className="flex min-w-0 flex-1 items-center gap-2"><Terminal className="size-4 shrink-0 text-primary" aria-hidden /><div className="min-w-0"><p className="text-sm font-medium">Linux 一键安装命令</p><p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">curl … | sudo bash -s -- agent …</p></div></div>
              <div className="flex shrink-0 flex-wrap gap-2"><CopyButton text={command.command} label="复制命令" /><Button type="button" variant="ghost" size="sm" onClick={() => void generate(command.node_id)} disabled={install.isPending}><RefreshCw aria-hidden />重新生成</Button></div>
            </div>

            <details className="advanced-panel"><summary><span className="flex items-center gap-2"><ChevronDown className="size-4" aria-hidden />展开完整命令与说明</span><span className="text-xs text-muted-foreground">高级</span></summary><div className="mt-4 space-y-3"><pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-lg border bg-muted/40 p-3 font-mono text-xs leading-6"><code>{command.command}</code></pre><div className="flex flex-wrap gap-2"><CopyButton text={command.command} label="复制完整命令" /><CopyButton text={command.bundle_base64} label="只复制一次性接入码" variant="ghost" /></div><div className="rounded-lg border p-3 text-xs leading-5 text-muted-foreground"><p className="font-medium text-foreground">执行平台与前置条件</p><p className="mt-1">{command.prerequisite ?? "在与发行包架构匹配的 Linux 主机上，以具备 sudo 权限的账号执行。"}</p></div></div></details>

            <div className="flex flex-col gap-2 rounded-lg border border-warning/30 bg-warning/5 p-3 text-xs leading-5 text-muted-foreground sm:flex-row sm:items-start"><ShieldAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden /><p>命令包含一次性接入凭据，请勿公开分享。运行后 Agent 会验证 Controller 身份与发行签名；过期命令必须重新生成。</p></div>
            <div aria-live="polite" className={expired ? "flex items-center gap-2 text-sm font-medium text-destructive" : "flex items-center gap-2 text-sm tabular-nums text-muted-foreground"}><Timer className="size-4" aria-hidden />{expired ? "安装命令已过期，请重新生成" : `剩余 ${formatCountdown(secondsLeft)}`}</div>
          </div>
          <DialogFooter><Button type="button" variant="outline" onClick={() => onOpenChange(false)}>完成</Button></DialogFooter>
        </>}
      </DialogContent>
    </Dialog>
  );
}

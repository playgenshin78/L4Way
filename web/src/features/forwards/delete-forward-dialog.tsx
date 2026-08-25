import { Clock3, Trash2, Zap } from "lucide-react";
import { useEffect, useState } from "react";

import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/lib/api/client";
import type { Forward, ForwardDeleteMode } from "@/lib/api/types";
import { cn } from "@/lib/utils";
import { useDeleteForward } from "./hooks";

export function DeleteForwardDialog({ forward, open, onOpenChange, onOperation }: { forward: Forward | null; open: boolean; onOpenChange: (open: boolean) => void; onOperation?: (operationId: string) => void }) {
  const [mode, setMode] = useState<ForwardDeleteMode>("drain");
  const [drainSeconds, setDrainSeconds] = useState(300);
  const [error, setError] = useState<string | null>(null);
  const remove = useDeleteForward();

  useEffect(() => {
    if (!open) return;
    setMode(forward?.lifecycle === "draining" ? "force" : "drain");
    setDrainSeconds(300);
    setError(null);
  }, [forward?.lifecycle, open]);

  async function submit() {
    if (!forward) return;
    if (mode === "drain" && (!Number.isInteger(drainSeconds) || drainSeconds < 30 || drainSeconds > 86_400)) return setError("平滑等待时间应为 30–86400 秒");
    setError(null);
    try {
      const result = await remove.mutateAsync({ id: forward.id, mode, resourceVersion: forward.resource_version, drainSeconds: mode === "drain" ? drainSeconds : undefined });
      onOpenChange(false);
      if (result.cleanup_task) onOperation?.(result.cleanup_task.id);
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "删除请求提交失败");
    }
  }

  const endpoint = forward ? `${forward.access_endpoint.address}:${forward.access_endpoint.port}` : "";
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl">
        <AlertDialogHeader><AlertDialogTitle>删除转发？</AlertDialogTitle><AlertDialogDescription>客户端访问地址 <span className="technical-value">{endpoint}</span> 将不再提供这项业务。请选择明确不同的删除方式。</AlertDialogDescription></AlertDialogHeader>
        {error ? <p role="alert" className="form-error">{error}</p> : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <button type="button" className={cn("rounded-xl border p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", mode === "drain" ? "border-primary bg-primary/5" : "hover:bg-muted/40", forward?.lifecycle === "draining" && "opacity-50")} disabled={forward?.lifecycle === "draining"} onClick={() => setMode("drain")} aria-pressed={mode === "drain"}><span className="flex items-center gap-2 text-sm font-semibold"><Clock3 className="size-4 text-primary" aria-hidden />平滑删除</span><span className="mt-2 block text-xs leading-5 text-muted-foreground">转发保持可见并显示 draining，停止新连接，等待期限后进入后台清理。</span></button>
          <button type="button" className={cn("rounded-xl border p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", mode === "force" ? "border-destructive bg-destructive/5" : "hover:bg-muted/40")} onClick={() => setMode("force")} aria-pressed={mode === "force"}><span className="flex items-center gap-2 text-sm font-semibold text-destructive"><Zap className="size-4" aria-hidden />立即删除</span><span className="mt-2 block text-xs leading-5 text-muted-foreground">立即退出活动列表并中断连接；残留规则转入可追踪的后台清理任务。</span></button>
        </div>
        {mode === "drain" ? <div><Label htmlFor="drain-seconds">最长等待时间（秒）</Label><Input id="drain-seconds" className="mt-1.5" type="number" min={30} max={86400} value={drainSeconds} onChange={(event) => setDrainSeconds(Number(event.target.value))} /><p className="mt-1 text-xs leading-5 text-muted-foreground">到期后即使仍有连接，也会进入清理。默认 300 秒。</p></div> : <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm leading-6"><p className="font-medium text-destructive">后台清理需要等待确认</p><p className="mt-1 text-muted-foreground">界面会立即移除转发，但会保留后台任务；执行环境离线、组件版本过旧或清理失败都会在操作记录中明确显示。</p></div>}
        <AlertDialogFooter><AlertDialogCancel disabled={remove.isPending}>取消</AlertDialogCancel><Button variant={mode === "force" ? "destructive" : "default"} onClick={() => void submit()} disabled={remove.isPending}><Trash2 aria-hidden />{remove.isPending ? "提交中…" : mode === "force" ? "确认立即删除" : "开始平滑删除"}</Button></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

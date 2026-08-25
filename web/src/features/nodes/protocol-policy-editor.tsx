import { AlertTriangle, CheckCircle2, Save } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { blockedReasonText, hasAllowedAction } from "@/components/shared/resource-state";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { ApiError } from "@/lib/api/client";
import type { L4WayNode, NodeProtocolBlocks } from "@/lib/api/types";
import { useUpdateNodeProtocolBlocks } from "./hooks";

const options: Array<{ key: keyof NodeProtocolBlocks; label: string; description: string }> = [
  { key: "http", label: "HTTP", description: "明文 HTTP 请求" },
  { key: "https", label: "HTTPS", description: "CONNECT 与常见 HTTPS 标识" },
  { key: "socks", label: "SOCKS", description: "SOCKS4 / SOCKS5 握手" },
  { key: "tls", label: "全部 TLS", description: "所有 TLS 握手，范围包含 HTTPS" },
];

function samePolicy(first: NodeProtocolBlocks, second: NodeProtocolBlocks) {
  return options.every((option) => first[option.key] === second[option.key]);
}

export function ProtocolPolicyEditor({ node }: { node: L4WayNode }) {
  const update = useUpdateNodeProtocolBlocks();
  const [source, setSource] = useState<NodeProtocolBlocks>({ ...node.protocol_blocks });
  const [sourceVersion, setSourceVersion] = useState(node.resource_version);
  const [draft, setDraft] = useState<NodeProtocolBlocks>({ ...node.protocol_blocks });
  const [error, setError] = useState<string | null>(null);
  const currentNodeID = useRef(node.id);
  const dirty = !samePolicy(draft, source);
  const serverChangedWhileDirty = dirty && node.resource_version !== sourceVersion;
  const canEdit = hasAllowedAction(node, "edit_protocol_policy");

  useEffect(() => {
    if (currentNodeID.current !== node.id) {
      currentNodeID.current = node.id;
      setSource({ ...node.protocol_blocks });
      setSourceVersion(node.resource_version);
      setDraft({ ...node.protocol_blocks });
      setError(null);
      return;
    }
    if (!dirty && (sourceVersion !== node.resource_version || !samePolicy(source, node.protocol_blocks))) {
      if (!samePolicy(source, node.protocol_blocks)) {
        setSource({ ...node.protocol_blocks });
        setDraft({ ...node.protocol_blocks });
      }
      setSourceVersion(node.resource_version);
    }
  }, [dirty, node.id, node.protocol_blocks, node.resource_version, source, sourceVersion]);

  async function save() {
    if (!dirty || !canEdit) return;
    setError(null);
    try {
      // Keep the version captured when this draft started. Polling may deliver a
      // newer node object while the user is editing; using that newer version
      // would silently overwrite the concurrent server-side change.
      const result = await update.mutateAsync({ nodeId: node.id, input: { resource_version: sourceVersion, protocol_blocks: draft } });
      setSource({ ...result.desired });
      setDraft({ ...result.desired });
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "策略提交失败，请稍后重试");
    }
  }

  return (
    <section className="space-y-3" aria-labelledby="protocol-policy-title">
      <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 id="protocol-policy-title" className="section-title">协议拦截策略</h3><p className="section-description">多个开关只修改本地草稿；点击一次保存后，完整策略原子提交。随机加密数据不会仅因端口或高熵特征被拦截。</p></div><Badge variant={node.protocol_blocks_sync === "in_sync" ? "success" : node.protocol_blocks_sync === "error" ? "destructive" : "warning"}>{node.protocol_blocks_sync === "in_sync" ? "节点已确认" : node.protocol_blocks_sync === "error" ? "应用失败" : "等待节点确认"}</Badge></div>
      {error ? <p role="alert" className="form-error">{error}</p> : null}
      {node.operation_status === "upgrade_required" ? <p className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm leading-6"><AlertTriangle className="mt-1 size-4 shrink-0 text-destructive" aria-hidden />Agent 版本不兼容，请先完成在线升级再修改策略。</p> : null}
      {node.node_status === "offline" && canEdit ? <p className="rounded-lg border border-warning/30 bg-warning/5 p-3 text-sm leading-6">节点当前离线。策略可以保存，并会在 Agent 重新连接后自动应用。</p> : null}
      {serverChangedWhileDirty ? <p className="rounded-lg border border-warning/30 bg-warning/5 p-3 text-sm leading-6">轮询发现服务端配置已经变化；你尚未保存的本地选择已保留。直接保存会由 resource_version 拒绝覆盖，请先取消本地修改并基于最新配置重新编辑。</p> : null}
      <div className="divide-y rounded-xl border">{options.map((option) => {
        const applied = node.applied_protocol_blocks?.[option.key] ?? false;
        return <div key={option.key} className="flex min-h-16 items-center justify-between gap-4 px-3 py-3"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><span className="text-sm font-medium">{option.label}</span>{draft[option.key] !== applied ? <Badge variant="warning">待应用</Badge> : <span className="flex items-center gap-1 text-xs text-muted-foreground"><CheckCircle2 className="size-3 text-success" aria-hidden />已应用一致</span>}</div><p className="mt-1 text-xs leading-5 text-muted-foreground">{option.description}</p></div><Switch checked={draft[option.key]} disabled={!canEdit} aria-label={`拦截 ${option.label}`} onCheckedChange={(checked) => setDraft((current) => ({ ...current, [option.key]: checked }))} /></div>;
      })}</div>
      <div className="flex flex-wrap items-center justify-between gap-3"><p className="text-xs text-muted-foreground">{dirty ? "有未保存修改；轮询不会覆盖草稿。" : canEdit ? "当前没有未保存修改。" : blockedReasonText(node)}</p><div className="flex gap-2">{dirty ? <Button variant="outline" size="sm" onClick={() => setDraft({ ...source })} disabled={update.isPending}>取消修改</Button> : null}<Button size="sm" onClick={save} disabled={!dirty || !canEdit || update.isPending}><Save aria-hidden />{update.isPending ? "提交中…" : "保存策略"}</Button></div></div>
    </section>
  );
}

import { AlertTriangle, LoaderCircle, Save } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Callout } from "@/components/shared/callout";
import { blockedReasonText, hasAllowedAction } from "@/components/shared/resource-state";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { ApiError } from "@/lib/api/client";
import type { L4WayNode, NodeProtocolBlocks } from "@/lib/api/types";
import { useUpdateNodeProtocolBlocks } from "./hooks";

const options: Array<{ key: keyof NodeProtocolBlocks; label: string; description: string }> = [
  { key: "http", label: "HTTP", description: "没有加密的网页请求" },
  { key: "https", label: "HTTPS", description: "加密的网页请求" },
  { key: "socks", label: "SOCKS", description: "SOCKS4 与 SOCKS5 代理" },
  { key: "tls", label: "全部 TLS", description: "所有加密握手，范围比 HTTPS 更大" },
];

function samePolicy(first: NodeProtocolBlocks, second: NodeProtocolBlocks) {
  return options.every((option) => first[option.key] === second[option.key]);
}

/** 每一项自己的状态，而不是整张卡片顶上挂一个总标记 */
type RowState = "live" | "unsaved" | "applying";

function ItemStatus({ state }: { state: RowState }) {
  if (state === "unsaved") return <Badge variant="warning">未保存</Badge>;
  if (state === "applying") {
    return (
      <Badge variant="info">
        <LoaderCircle className="size-3 animate-spin" aria-hidden />
        正在生效
      </Badge>
    );
  }
  return <span className="text-body-sm text-muted-foreground">已生效</span>;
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
      // 保留草稿开始时的版本号。后台刷新可能带回更新的节点数据，
      // 若改用那个新版本保存，会把别人刚做的改动悄悄覆盖掉。
      const result = await update.mutateAsync({ nodeId: node.id, input: { resource_version: sourceVersion, protocol_blocks: draft } });
      setSource({ ...result.desired });
      setDraft({ ...result.desired });
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "保存失败，请稍后重试");
    }
  }

  function rowState(key: keyof NodeProtocolBlocks): RowState {
    const applied = node.applied_protocol_blocks?.[key] ?? false;
    if (draft[key] !== source[key]) return "unsaved";
    if (source[key] !== applied) return "applying";
    return "live";
  }

  return (
    <section className="flex flex-col gap-field" aria-labelledby="protocol-policy-title">
      <div>
        <h3 id="protocol-policy-title" className="section-title">
          协议拦截策略
        </h3>
        <p className="section-description">
          打开后，经过这台机器的转发流量里，符合该协议特征的连接会被断开。判断依据是连接开头的握手内容，
          不是端口号——所以随机加密数据不会仅因端口或高熵特征被拦截。
        </p>
      </div>

      {error ? (
        <p role="alert" className="form-error">
          {error}
        </p>
      ) : null}

      {node.operation_status === "upgrade_required" ? (
        <Callout tone="danger" icon={AlertTriangle}>
          这台机器上的程序版本太旧，不支持这项设置。请先完成升级再修改。
        </Callout>
      ) : null}

      {node.node_status === "offline" && canEdit ? (
        <Callout tone="warn">这台机器当前离线。改动可以保存，等它重新连上后会自动生效。</Callout>
      ) : null}

      {serverChangedWhileDirty ? (
        <Callout tone="warn">
          这项设置在别处刚被改过，服务端配置已经变化。你未保存的选择仍然保留着，但直接保存会被拒绝，
          以免覆盖掉别人的改动——请先撤销修改看到最新设置，再改一次。
        </Callout>
      ) : null}

      <div className="divide-y overflow-hidden rounded-xl border">
        {options.map((option) => (
          <div key={option.key} className="flex min-h-16 items-center justify-between gap-4 px-3 py-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-body font-medium">{option.label}</span>
                {/* 状态标在每一项自己身上：哪一项没保存、哪一项还在生效，一眼可辨 */}
                <ItemStatus state={rowState(option.key)} />
              </div>
              <p className="mt-1 text-body-sm text-muted-foreground">{option.description}</p>
            </div>
            <Switch
              checked={draft[option.key]}
              disabled={!canEdit}
              aria-label={`拦截 ${option.label}`}
              onCheckedChange={(checked) => setDraft((current) => ({ ...current, [option.key]: checked }))}
            />
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-body-sm text-muted-foreground">
          {dirty ? "有未保存修改" : canEdit ? "所有改动都已保存" : blockedReasonText(node)}
        </p>
        <div className="flex gap-2">
          {dirty ? (
            <Button variant="outline" size="sm" onClick={() => setDraft({ ...source })} disabled={update.isPending}>
              撤销修改
            </Button>
          ) : null}
          <Button size="sm" onClick={save} disabled={!dirty || !canEdit || update.isPending}>
            <Save aria-hidden />
            {update.isPending ? "保存中…" : "保存策略"}
          </Button>
        </div>
      </div>
    </section>
  );
}

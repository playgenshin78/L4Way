import { AlertTriangle, CheckCircle2, CircleDashed, CloudOff, LoaderCircle, Radio, Server } from "lucide-react";
import type { ReactNode } from "react";

import { Badge, type BadgeProps } from "@/components/ui/badge";
import type { ResourceState } from "@/lib/api/types";
import { cn } from "@/lib/utils";

type BadgeVariant = NonNullable<BadgeProps["variant"]>;

/** 语气：ok 正常 · info 进行中 · warn 需要注意 · danger 出错 · neutral 无需强调 */
export type Tone = "ok" | "info" | "warn" | "danger" | "neutral";

export const desiredLabels: Record<string, string> = {
  active: "运行中",
  paused: "已暂停",
  draining: "平滑删除中",
  deleted: "已移出",
  accepting_new_work: "接收新业务",
  existing_work_only: "仅保留现有业务",
  needs_configuration: "待配置",
  needs_bind_address: "待选择绑定地址",
  configured: "已配置",
  accepting_new_forwards: "允许新建转发",
  existing_forwards_only: "仅保留现有转发",
  admission_blocked: "准入受阻",
  operational: "运行中",
  revision_active: "目标版本已发布",
  rolled_back: "已回滚",
  revoked: "身份已吊销",
};

export const syncLabels: Record<string, string> = {
  in_sync: "已同步",
  syncing: "同步中",
  error: "同步失败",
  not_confirmed: "未确认",
};

export const nodeLabels: Record<string, string> = {
  online: "节点在线",
  offline: "节点离线",
  mixed: "部分节点离线",
  pending: "节点待接入",
  revoked: "身份已吊销",
  no_nodes: "暂无节点",
  available: "节点可用",
  unavailable: "节点不可用",
  unknown: "节点状态未知",
  not_applicable: "不涉及节点",
};

export const reachabilityLabels: Record<string, string> = {
  reachable: "业务可达",
  unreachable: "业务不可达",
  unknown: "可达性未检测",
  not_applicable: "不适用",
};

export const operationLabels: Record<string, string> = {
  ready: "无后台任务",
  syncing: "配置下发中",
  cleaning: "后台清理中",
  draining: "等待连接排空",
  completed: "任务已完成",
  failed: "任务失败",
  abandoned: "已放弃清理",
  upgrade_required: "需要升级 Agent",
  revoked: "身份已吊销",
};

const reasonLabels: Record<string, string> = {
  agent_upgrade_required: "节点 Agent 版本过旧，请先升级后再继续。",
  cleanup_failed: "后台清理失败，请打开操作记录查看涉及节点和错误。",
  config_syncing: "上一项配置仍在同步，请等待节点确认后重试。",
  eligible_ingress_node_required: "还没有可用于创建线路的入口节点。",
  forward_cleanup_pending: "该节点仍有转发清理任务未完成。",
  forward_deleting: "转发正在删除，不能执行其他修改。",
  line_cleanup_pending: "线路仍有后台清理任务，完成后才能删除或修改拓扑。",
  line_has_forwards: "该线路仍承载转发，请先处理关联转发。",
  line_node_not_accepting_new_work: "线路所需节点当前不接收新业务。",
  line_node_offline: "线路所需节点离线，暂时不能创建新转发。",
  line_not_accepting_new_forwards: "线路已停止接收新转发。",
  line_required: "请先创建或分配一条线路。",
  line_unavailable: "转发所属线路当前不可用。",
  node_bind_address_required: "请从 Agent 观测地址中选择至少一个节点接收地址。",
  node_has_forwards: "节点仍承载转发，不能执行这项危险操作。",
  node_has_lines: "节点仍被线路引用，请先迁移或删除相关线路。",
  node_not_synced: "节点尚未确认最新配置。",
  node_offline: "节点离线；允许保存的配置会在重连后应用。",
  node_required: "请先接入一台 Linux 节点。",
  placement_unavailable: "当前没有满足条件的转发节点。",
  port_pool_exhausted: "线路端口池已用尽。",
  required_node_unavailable: "所需节点不可用。",
  residual_rules_may_remain: "清理已被放弃，离线节点上可能仍有规则残留。",
  state_projection_unavailable: "Controller 暂时无法读取权威状态，请刷新重试。",
  usable_line_required: "当前没有可创建转发的线路。",
};

function humanize(value: string) {
  return value.split("_").join(" ");
}

const OK = ["in_sync", "online", "available", "reachable", "completed", "active", "accepting_new_work", "accepting_new_forwards", "operational", "configured"];
const IN_PROGRESS = ["syncing", "cleaning", "draining", "pending", "revision_active", "not_confirmed"];
const NEEDS_ATTENTION = ["needs_configuration", "needs_bind_address", "admission_blocked", "mixed", "existing_work_only", "existing_forwards_only", "rolled_back"];
const FAILED = ["error", "failed", "unreachable", "upgrade_required", "revoked", "abandoned", "offline", "unavailable"];

export function toneFor(value: string): Tone {
  if (OK.includes(value)) return "ok";
  if (IN_PROGRESS.includes(value)) return "info";
  if (NEEDS_ATTENTION.includes(value)) return "warn";
  if (FAILED.includes(value)) return "danger";
  return "neutral";
}

const toneToVariant: Record<Tone, BadgeVariant> = {
  ok: "success",
  info: "info",
  warn: "warning",
  danger: "destructive",
  neutral: "secondary",
};

export function hasAllowedAction(resource: Pick<ResourceState, "allowed_actions"> | null | undefined, action: string) {
  return Boolean(resource?.allowed_actions.includes(action));
}

export function blockedReasonText(resource: Pick<ResourceState, "blocked_reasons"> | null | undefined) {
  const reasons = resource?.blocked_reasons ?? [];
  if (!reasons.length) return "后端当前不允许执行此操作。";
  return `${reasons.map((reason) => (reasonLabels[reason] ?? humanize(reason)).replace(/[。；]+$/, "")).join("；")}。`;
}

export function isResourceBusy(resource: Pick<ResourceState, "sync_status" | "operation_status"> | null | undefined) {
  if (!resource) return false;
  return resource.sync_status === "syncing" || ["syncing", "cleaning", "draining"].includes(resource.operation_status);
}

export function isOperationTerminal(status: string) {
  return ["completed", "failed", "abandoned", "upgrade_required"].includes(status);
}

const dotTone: Record<Tone, string> = {
  ok: "bg-ok-ink",
  info: "bg-info-ink",
  warn: "bg-warn-ink",
  danger: "bg-danger-ink",
  neutral: "bg-muted-foreground",
};

/** 状态圆点：健康状态下唯一的彩色元素 */
export function StatusDot({ tone, className }: { tone: Tone; className?: string }) {
  return <span className={cn("size-1.5 shrink-0 rounded-full", dotTone[tone], className)} aria-hidden />;
}

interface Axis {
  key: string;
  label: string;
  tone: Tone;
  icon?: ReactNode;
}

function collectDeviations(state: ResourceState, showNodeStatus: boolean, desiredLabel: string): Axis[] {
  const axes: Axis[] = [
    {
      key: "sync",
      label: syncLabels[state.sync_status] ?? humanize(state.sync_status),
      tone: toneFor(state.sync_status),
      icon: state.sync_status === "syncing" ? <LoaderCircle className="size-3 animate-spin" aria-hidden /> : undefined,
    },
  ];
  if (showNodeStatus && state.node_status !== "not_applicable") {
    axes.push({
      key: "node",
      label: nodeLabels[state.node_status] ?? humanize(state.node_status),
      tone: toneFor(state.node_status),
      icon: state.node_status === "offline" ? <CloudOff className="size-3" aria-hidden /> : <Server className="size-3" aria-hidden />,
    });
  }
  if (state.reachability !== "not_applicable") {
    axes.push({
      key: "reach",
      label: reachabilityLabels[state.reachability] ?? humanize(state.reachability),
      tone: toneFor(state.reachability),
      icon: <Radio className="size-3" aria-hidden />,
    });
  }
  axes.push({
    key: "operation",
    label: operationLabels[state.operation_status] ?? humanize(state.operation_status),
    tone: toneFor(state.operation_status),
    icon: ["syncing", "cleaning", "draining"].includes(state.operation_status) ? <CircleDashed className="size-3 animate-spin" aria-hidden /> : undefined,
  });

  const severity: Record<Tone, number> = { danger: 0, warn: 1, info: 2, ok: 3, neutral: 4 };
  const deviating = axes
    .filter((axis) => axis.tone === "danger" || axis.tone === "warn" || axis.tone === "info")
    .sort((a, b) => severity[a.tone] - severity[b.tone]);

  /*
   * 五个轴不是彼此独立的：身份被吊销时 desired / node / operation 会同时变成 revoked，
   * 于是同一个词被显示三遍。这里按标签去重，只保留第一次出现（已按严重度排过序）。
   *
   * 但不做"最多显示 N 个"的截断——真正独立的组合确实存在，
   * 例如 同步中 + 节点离线 + 需要升级 Agent 是三个不同的问题，砍掉任何一个都是隐瞒。
   */
  // desiredLabel 一并计入去重：吊销时目标状态本身就是「身份已吊销」
  const seen = new Set<string>([desiredLabel]);
  return deviating.filter((axis) => {
    if (seen.has(axis.label)) return false;
    seen.add(axis.label);
    return true;
  });
}

/**
 * 列表行里的状态：默认只显示偏离正常的部分。
 *
 * 一切正常时只有一个安静的圆点加一个词——三个「运行中/已同步/节点在线」徽章
 * 合起来只说明"没有任何事情需要你关心"，反而让真正的异常淹没在里面。
 * 完整五轴留在详情抽屉的 ResourceStatePanel。
 */
export function StatusSummary({
  state,
  className,
  showNodeStatus = true,
}: {
  state: ResourceState;
  className?: string;
  showNodeStatus?: boolean;
}) {
  const desiredLabel = desiredLabels[state.desired_status] ?? humanize(state.desired_status);
  const desiredTone = toneFor(state.desired_status);
  const deviations = collectDeviations(state, showNodeStatus, desiredLabel);

  if (deviations.length === 0) {
    return (
      <span className={cn("inline-flex items-center gap-2 text-body-sm text-muted-foreground", className)} aria-label={`状态：${desiredLabel}`}>
        <StatusDot tone={desiredTone === "neutral" ? "neutral" : "ok"} />
        {desiredLabel}
      </span>
    );
  }

  /*
   * 排列：最严重的那一个领头，用实心徽章承担全部颜色重量；
   * 其余用描边 + 彩色圆点，信息一个不少，但不会变成三块同样刺眼的色块。
   * 目标状态本身如果不是异常，就退回到前缀式的安静写法。
   */
  const [lead, ...rest] = deviations;
  const desiredIsDeviation = desiredTone !== "ok" && desiredTone !== "neutral";

  return (
    <div className={cn("flex flex-wrap items-center gap-1.5", className)} aria-label="资源状态">
      {desiredIsDeviation ? (
        <Badge variant={toneToVariant[desiredTone]}>{desiredLabel}</Badge>
      ) : (
        <span className="inline-flex items-center gap-1.5 text-body-sm text-muted-foreground">
          <StatusDot tone={desiredTone === "neutral" ? "neutral" : "ok"} />
          {desiredLabel}
        </span>
      )}

      <Badge variant={toneToVariant[lead.tone]}>
        {lead.icon}
        {lead.label}
      </Badge>

      {rest.map((axis) => (
        <Badge key={axis.key} variant="outline" className="text-muted-foreground">
          <StatusDot tone={axis.tone} />
          {axis.label}
        </Badge>
      ))}
    </div>
  );
}

/** 详情视图里的完整五轴。列表行不要用这个。 */
export function ResourceStatePanel({ state, className, showNodeStatus = true }: { state: ResourceState; className?: string; showNodeStatus?: boolean }) {
  const rows: Array<[string, string, Tone]> = [
    ["目标状态", desiredLabels[state.desired_status] ?? humanize(state.desired_status), toneFor(state.desired_status)],
    ["配置同步", syncLabels[state.sync_status] ?? humanize(state.sync_status), toneFor(state.sync_status)],
    ...(showNodeStatus
      ? ([["节点状态", nodeLabels[state.node_status] ?? humanize(state.node_status), toneFor(state.node_status)]] as Array<[string, string, Tone]>)
      : []),
    ["业务可达性", reachabilityLabels[state.reachability] ?? humanize(state.reachability), toneFor(state.reachability)],
    ["后台操作", operationLabels[state.operation_status] ?? humanize(state.operation_status), toneFor(state.operation_status)],
  ];
  return (
    <section className={cn("rounded-xl border bg-muted/50 p-card", className)} aria-label="权威状态">
      <div className="grid gap-x-6 gap-y-field sm:grid-cols-2">
        {rows.map(([label, value, tone]) => (
          <div key={label}>
            <p className="text-label uppercase text-muted-foreground">{label}</p>
            <p className="mt-1 flex items-center gap-2 text-body font-medium">
              <StatusDot tone={tone} />
              {value}
            </p>
          </div>
        ))}
      </div>
      {state.blocked_reasons.length ? (
        <div className="mt-card flex items-start gap-2.5 rounded-lg border border-warn-line bg-warn-surface px-3 py-2.5 text-body-sm text-warn-ink">
          <AlertTriangle className="mt-1 size-4 shrink-0" aria-hidden />
          <div>
            <p className="font-semibold">当前限制</p>
            <ul className="mt-1 space-y-1">
              {state.blocked_reasons.map((reason) => (
                <li key={reason}>{reasonLabels[reason] ?? humanize(reason)}</li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}
    </section>
  );
}

/** 单条状态徽章，供操作记录等需要单独标一个值的地方使用 */
export function SingleStateBadge({ value, label, icon }: { value: string; label: string; icon?: ReactNode }) {
  const tone = toneFor(value);
  return (
    <Badge variant={toneToVariant[tone]}>
      {icon ?? (tone === "ok" ? <CheckCircle2 className="size-3" aria-hidden /> : null)}
      {label}
    </Badge>
  );
}

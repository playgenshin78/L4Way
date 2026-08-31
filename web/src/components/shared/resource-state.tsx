import { AlertTriangle, CheckCircle2, CircleDashed, CloudOff, LoaderCircle, Radio, Server } from "lucide-react";
import type { ReactNode } from "react";

import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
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
  accepting_new_work: "接收新转发",
  existing_work_only: "只保留现有转发",
  needs_configuration: "待配置",
  needs_bind_address: "待选监听地址",
  configured: "已配置",
  accepting_new_forwards: "允许新建转发",
  existing_forwards_only: "仅保留现有转发",
  admission_blocked: "暂停接收新转发",
  operational: "运行中",
  revision_active: "新配置已发布",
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
  reachable: "目标可达",
  unreachable: "目标连不上",
  unknown: "尚未检测",
  not_applicable: "不适用",
};

export const operationLabels: Record<string, string> = {
  ready: "无后台任务",
  syncing: "配置同步中",
  cleaning: "后台清理中",
  draining: "等待连接排空",
  completed: "任务已完成",
  failed: "任务失败",
  abandoned: "已放弃清理",
  upgrade_required: "需要升级 Agent",
  revoked: "身份已吊销",
};

const reasonLabels: Record<string, string> = {
  agent_upgrade_required: "这台机器上的 Agent 版本过旧，请先升级再继续。",
  cleanup_failed: "清理失败了。打开操作记录可以看到是哪台机器、错在哪里。",
  config_syncing: "上一次改动还在同步，等机器确认后再试。",
  eligible_ingress_node_required: "还没有可以用来建线路的机器。",
  forward_cleanup_pending: "这台机器还有转发没清理完。",
  forward_deleting: "这条转发正在删除，暂时不能做其他修改。",
  line_cleanup_pending: "这条线路还有清理任务没完成，完成后才能删除或改动。",
  line_has_forwards: "这条线路上还有转发在用，请先处理它们。",
  line_node_not_accepting_new_work: "这条线路要用的机器暂时不接收新转发。",
  line_node_offline: "这条线路要用的机器离线了，暂时不能新建转发。",
  line_not_accepting_new_forwards: "这条线路已经不再接收新转发。",
  line_required: "请先创建一条线路，或让管理员分配一条给你。",
  line_unavailable: "这条转发用的线路当前不可用。",
  node_bind_address_required: "请至少选一个这台机器要监听的地址。",
  node_has_forwards: "这台机器上还有转发在跑，不能执行这项危险操作。",
  node_has_lines: "还有线路在用这台机器，请先改动或删除那些线路。",
  node_not_synced: "这台机器还没确认最新配置。",
  node_offline: "机器离线；保存的配置会在它重新连上后生效。",
  node_required: "请先接入一台 Linux 机器。",
  placement_unavailable: "当前没有可用的机器来承载这条转发。",
  port_pool_exhausted: "这条线路的端口已经用完了。",
  required_node_unavailable: "需要的那台机器当前不可用。",
  residual_rules_may_remain: "清理已放弃，那台离线机器上可能还留着旧的转发规则。",
  state_projection_unavailable: "暂时读不到最新状态，请刷新后重试。",
  usable_line_required: "当前没有可以用来建转发的线路。",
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
  if (!reasons.length) return "当前不能执行这项操作。";
  return `${reasons.map((reason) => (reasonLabels[reason] ?? humanize(reason)).replace(/[。；]+$/, "")).join("；")}。`;
}

export function isResourceBusy(resource: Pick<ResourceState, "sync_status" | "operation_status"> | null | undefined) {
  if (!resource) return false;
  return resource.sync_status === "syncing" || ["syncing", "cleaning", "draining"].includes(resource.operation_status);
}

export function isOperationTerminal(status: string) {
  return ["completed", "failed", "abandoned", "upgrade_required"].includes(status);
}

const inkTone: Record<Tone, string> = {
  ok: "text-ok-ink",
  info: "text-info-ink",
  warn: "text-warn-ink",
  danger: "text-danger-ink",
  neutral: "text-muted-foreground",
};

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
  /*
   * desiredLabel 一并计入去重：吊销时设定状态本身就是「身份已吊销」。
   * 除了完全相同，还要挡住互相包含的说法：同步轴给「同步中」、
   * 操作轴给「配置同步中」，并排写出来是「同步中 · 配置同步中」——
   * 同一件事换了个说法，读的人会以为是两个问题。留长的那个，它更具体。
   */
  const kept: Axis[] = [];
  const seen: string[] = [desiredLabel];
  for (const axis of deviating) {
    if (seen.some((label) => label.includes(axis.label) || axis.label.includes(label))) continue;
    seen.push(axis.label);
    kept.push(axis);
  }
  return kept;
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
  quietWhenHealthy = false,
  stacked = false,
  plain = false,
}: {
  state: ResourceState;
  className?: string;
  showNodeStatus?: boolean;
  /** 行首已经有健康圆点时，这里健康就什么都不显示 */
  quietWhenHealthy?: boolean;
  /**
   * 两行写法：第一行圆点加主状态，第二行灰字写具体原因，一枚徽章都不用。
   * 用在状态是本列主角、且列宽够的表上（操作记录）。徽章适合「平时是空的、
   * 一出现就该被看见」的例外列；当每一行都必然有状态时，满屏色块反而没了重点。
   */
  stacked?: boolean;
  /**
   * 只写字，不画点也不上徽章。给行首已经有圆点的表用（转发）：
   * 颜色在行首扫一眼就够了，这一列负责说出它叫什么。
   */
  plain?: boolean;
}) {
  const desiredLabel = desiredLabels[state.desired_status] ?? humanize(state.desired_status);
  const desiredTone = toneFor(state.desired_status);
  const deviations = collectDeviations(state, showNodeStatus, desiredLabel);

  const desiredIsDeviation = desiredTone !== "ok" && desiredTone !== "neutral";

  /*
   * 安静写法只适用于设定状态本身健康、且没有其他异常的情况。
   * 不能只看 deviations 是否为空：身份被吊销时三个轴都是 revoked，
   * 去重后 deviations 恰好为空，若此时仍走安静分支，
   * 一个已吊销的节点会显示成绿点，把危险状态渲染成正常。
   */
  if (deviations.length === 0 && !desiredIsDeviation) {
    if (quietWhenHealthy) return null;
    if (plain) {
      return <span className={cn("block max-w-full truncate text-body-sm text-muted-foreground", className)}>{desiredLabel}</span>;
    }
    return (
      <span className={cn("inline-flex items-center gap-2 text-body-sm text-muted-foreground", className)} aria-label={`状态：${desiredLabel}`}>
        <StatusDot tone={desiredTone} />
        {desiredLabel}
      </span>
    );
  }

  /*
   * 排列：最严重的那一个领头，用实心徽章承担全部颜色重量；
   * 其余用描边 + 彩色圆点，信息一个不少，但不会变成几块同样刺眼的色块。
   */
  /*
   * 表格行的行高是固定的，宽度也有限。三个状态硬塞进去只有两种下场：
   * 撑成两行（行高参差）或者截断成"等待连扌"。所以这里只放领头的那个，
   * 其余收进 +N，悬停可读、点开行就是完整五轴。信息没有丢，只是不硬挤。
   */
  const [firstDeviation, ...tail] = deviations;
  const lead = desiredIsDeviation
    ? { key: "desired", label: desiredLabel, tone: desiredTone, icon: undefined as ReactNode }
    : firstDeviation;
  const rest = desiredIsDeviation ? deviations : tail;

  if (plain) {
    const head = lead ?? { label: desiredLabel, tone: desiredTone };
    const all = [head.label, ...rest.map((axis) => axis.label)].join(" · ");
    return (
      <span
        className={cn("block max-w-full truncate text-body-sm", head.tone === "danger" ? "font-medium text-danger-ink" : head.tone === "warn" ? "font-medium text-warn-ink" : "text-muted-foreground", className)}
        title={all}
      >
        {all}
      </span>
    );
  }

  if (stacked) {
    const head = lead ?? { label: desiredLabel, tone: desiredTone };
    const reasons = rest.map((axis) => axis.label).join(" · ");
    return (
      <div className={cn("min-w-0", className)} aria-label="资源状态">
        <span className="flex items-center gap-2 text-body-sm">
          <StatusDot tone={head.tone} />
          {head.label}
        </span>
        {/* 没有别的原因就不写第二行——把第一行原样重复一遍等于什么都没说 */}
        {reasons ? (
          <span className="mt-0.5 block truncate text-label normal-case text-muted-foreground" title={reasons}>
            {reasons}
          </span>
        ) : null}
      </div>
    );
  }

  return (
    <div className={cn("flex min-w-0 flex-nowrap items-center gap-2 overflow-hidden", className)} aria-label="资源状态">
      {desiredIsDeviation ? null : (
        <span className="inline-flex shrink-0 items-center gap-1.5 text-body-sm text-muted-foreground">
          <StatusDot tone={desiredTone} />
          {desiredLabel}
        </span>
      )}

      {lead ? (
        <Badge variant={toneToVariant[lead.tone]} className="shrink-0">
          {lead.icon}
          {lead.label}
        </Badge>
      ) : null}

      {rest.length ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <span
              tabIndex={0}
              className="shrink-0 cursor-default rounded-md border border-border px-1.5 py-0.5 text-label text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              +{rest.length}
            </span>
          </TooltipTrigger>
          <TooltipContent>
            <ul className="flex flex-col gap-1">
              {rest.map((axis) => (
                <li key={axis.key} className="flex items-center gap-1.5">
                  <StatusDot tone={axis.tone} />
                  {axis.label}
                </li>
              ))}
            </ul>
          </TooltipContent>
        </Tooltip>
      ) : null}
    </div>
  );
}

/**
 * 行首的健康圆点：一眼看出这行有没有事，不占标签位置。
 * 具体是什么状态悬停可读，异常时状态列里还会有徽章。
 */
export function StatusDotSummary({ state, showNodeStatus = true }: { state: ResourceState; showNodeStatus?: boolean }) {
  const desiredLabel = desiredLabels[state.desired_status] ?? humanize(state.desired_status);
  const desiredTone = toneFor(state.desired_status);
  const deviations = collectDeviations(state, showNodeStatus, desiredLabel);
  const worst = deviations[0];
  const tone: Tone = desiredTone !== "ok" && desiredTone !== "neutral" ? desiredTone : worst ? worst.tone : desiredTone;
  const labels = [desiredLabel, ...deviations.map((axis) => axis.label)];

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          className="inline-flex size-4 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={`状态：${labels.join("、")}`}
        >
          <StatusDot tone={tone} className="size-2" />
        </span>
      </TooltipTrigger>
      <TooltipContent>
        <ul className="flex flex-col gap-1">
          {labels.map((label) => (
            <li key={label}>{label}</li>
          ))}
        </ul>
      </TooltipContent>
    </Tooltip>
  );
}

/** 详情视图里的完整五轴。列表行不要用这个。 */
export function ResourceStatePanel({
  state,
  className,
  showNodeStatus = true,
  showBlockedReasons = true,
}: {
  state: ResourceState;
  className?: string;
  showNodeStatus?: boolean;
  /** 调用方已经把同一件事写成待办并给了入口时关掉，别在一屏里说两遍 */
  showBlockedReasons?: boolean;
}) {
  const rows: Array<[string, string, Tone]> = [
    ["设定状态", desiredLabels[state.desired_status] ?? humanize(state.desired_status), toneFor(state.desired_status)],
    ["配置同步", syncLabels[state.sync_status] ?? humanize(state.sync_status), toneFor(state.sync_status)],
    ...(showNodeStatus
      ? ([["节点状态", nodeLabels[state.node_status] ?? humanize(state.node_status), toneFor(state.node_status)]] as Array<[string, string, Tone]>)
      : []),
    ["目标可达性", reachabilityLabels[state.reachability] ?? humanize(state.reachability), toneFor(state.reachability)],
    ["后台任务", operationLabels[state.operation_status] ?? humanize(state.operation_status), toneFor(state.operation_status)],
  ];
  return (
    <section className={cn("rounded-xl border bg-muted/50 p-card", className)} aria-label="当前状态">
      <div className="grid gap-x-6 gap-y-field sm:grid-cols-2">
        {rows.map(([label, value, tone]) => (
          <div key={label}>
            <p className="text-label text-muted-foreground">{label}</p>
            <p className="mt-1 flex items-center gap-2 text-body font-medium">
              <StatusDot tone={tone} />
              {value}
            </p>
          </div>
        ))}
      </div>
      {showBlockedReasons && state.blocked_reasons.length ? (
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

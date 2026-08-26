import { cloneElement, isValidElement, useId, type ReactElement, type ReactNode } from "react";
import { Info } from "lucide-react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { blockedReasonText, hasAllowedAction } from "@/components/shared/resource-state";
import type { ResourceState } from "@/lib/api/types";
import { cn } from "@/lib/utils";

type GuardResource = Pick<ResourceState, "allowed_actions" | "blocked_reasons"> | null | undefined;

export interface ActionState {
  allowed: boolean;
  /** 不允许时的可读原因；允许时为 null */
  reason: string | null;
}

/**
 * 把后端的 allowed_actions / blocked_reasons 解析成一个可以直接渲染的判断。
 * resource 尚未加载时按“不允许”处理，并给出加载中的说明。
 *
 * 刻意不叫 useActionState：React 19 已经有同名 hook，而这里是纯函数，
 * 用 use 前缀会让人误以为它受 hook 调用规则约束。
 */
export function actionState(
  resource: GuardResource,
  /** 省略表示这里没有后端权限门，只受本地 disabled 约束 */
  action: string | undefined,
  options?: { loadingReason?: string; disabled?: boolean; disabledReason?: string },
): ActionState {
  if (options?.disabled) {
    return { allowed: false, reason: options.disabledReason ?? "当前不可执行此操作。" };
  }
  if (!action) return { allowed: true, reason: null };
  if (!resource) {
    return { allowed: false, reason: options?.loadingReason ?? "正在读取权威状态…" };
  }
  if (hasAllowedAction(resource, action)) return { allowed: true, reason: null };
  return { allowed: false, reason: blockedReasonText(resource) };
}

/**
 * 受权限约束的按钮必须走这里。
 *
 * 直接给禁用按钮加 title 是没用的：Button 带着 disabled:pointer-events-none，
 * 浏览器不会触发 hover，原生 tooltip 永远不会出现。
 * 这里把按钮包在一个仍然接收指针事件的容器里，原因同时进入 tooltip 和 aria-describedby，
 * 鼠标、键盘和读屏用户都能拿到解释。
 *
 * 包裹结构在允许与不允许之间保持不变，只切换 disabled 和 tabIndex——
 * 否则状态一变按钮就会被卸载重建，外部持有的引用会指向一个已经脱离文档的节点。
 */
export function ActionGuard({
  resource,
  action,
  children,
  loadingReason,
  disabled,
  disabledReason,
  className,
}: {
  resource?: GuardResource;
  /** 省略表示没有后端权限门，只受 disabled 约束（例如 Controller 尚未配置接入地址） */
  action?: string;
  children: ReactElement<{ disabled?: boolean; "aria-describedby"?: string }>;
  loadingReason?: string;
  disabled?: boolean;
  disabledReason?: string;
  className?: string;
}) {
  const describedById = useId();
  const state = actionState(resource, action, { loadingReason, disabled, disabledReason });

  if (!isValidElement(children)) return children;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/*
         * 这一层不设 pointer-events-none，所以禁用时 hover 仍能触发；
         * tabIndex 只在禁用时打开，让键盘用户也能停到这里读原因，
         * 按钮可用时不留多余的 tab 停靠点。
         */}
        <span
          tabIndex={state.allowed ? undefined : 0}
          className={cn(
            "inline-flex rounded-md",
            !state.allowed &&
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
            className,
          )}
        >
          {cloneElement(children, {
            disabled: state.allowed ? children.props.disabled : true,
            "aria-describedby": state.allowed ? children.props["aria-describedby"] : describedById,
          })}
        </span>
      </TooltipTrigger>
      {state.allowed ? null : (
        <TooltipContent id={describedById} role="note">
          {state.reason}
        </TooltipContent>
      )}
    </Tooltip>
  );
}

/**
 * 菜单项里的阻止原因走内联，不走 tooltip：
 * 下拉菜单项禁用后同样吃掉指针事件，而且悬停解释会打断键盘导航。
 * 直接把原因写在标签下面，不需要任何交互就能看到。
 */
export function BlockedHint({ reason, className }: { reason: string | null; className?: string }) {
  if (!reason) return null;
  return (
    <span className={cn("mt-1 flex items-start gap-1.5 text-label normal-case leading-5 text-muted-foreground", className)}>
      <Info className="mt-0.5 size-3 shrink-0" aria-hidden />
      <span>{reason}</span>
    </span>
  );
}

/** 菜单项内容：不可执行时把原因直接显示在标签下方，不需要任何悬停 */
export function GuardedMenuItemLabel({
  label,
  reason,
  icon,
}: {
  label: ReactNode;
  reason: string | null;
  icon?: ReactNode;
}) {
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="flex items-center gap-2">
        {icon}
        {label}
      </span>
      <BlockedHint reason={reason} />
    </span>
  );
}

import { AlertTriangle, CheckCircle2, Info, OctagonAlert, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

export type CalloutTone = "info" | "warn" | "danger" | "ok";

const toneStyles: Record<CalloutTone, { box: string; icon: LucideIcon; role: "alert" | "status" }> = {
  info: { box: "border-info-line bg-info-surface text-info-ink", icon: Info, role: "status" },
  warn: { box: "border-warn-line bg-warn-surface text-warn-ink", icon: AlertTriangle, role: "status" },
  danger: { box: "border-danger-line bg-danger-surface text-danger-ink", icon: OctagonAlert, role: "alert" },
  ok: { box: "border-ok-line bg-ok-surface text-ok-ink", icon: CheckCircle2, role: "status" },
};

/**
 * 影响整页或整块的状态提示。
 *
 * 反馈只有三个去处：瞬时结果走 toast，表单内错误走内联 FormMessage，
 * 影响整页的状态走这里。不要再手写 border-warning/30 bg-warning/5 的盒子。
 */
export function Callout({
  tone = "info",
  title,
  children,
  action,
  icon,
  className,
}: {
  tone?: CalloutTone;
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  icon?: LucideIcon;
  className?: string;
}) {
  const style = toneStyles[tone];
  const Icon = icon ?? style.icon;

  return (
    <div
      role={style.role}
      className={cn(
        "flex flex-col gap-field rounded-xl border p-card sm:flex-row sm:items-center sm:justify-between",
        style.box,
        className,
      )}
    >
      <div className={cn("flex min-w-0 flex-1 gap-3", children ? "items-start" : "items-center")}>
        <Icon className={cn("size-4 shrink-0", children && "mt-0.5")} aria-hidden />
        <div className="min-w-0 flex-1">
          {title ? <p className="text-body font-semibold">{title}</p> : null}
          {/* 不要在这里加 opacity：ink token 是按 4.5:1 调好的，调暗会把对比度打回不合格 */}
          {children ? <div className={cn("text-body-sm leading-6", title && "mt-1")}>{children}</div> : null}
        </div>
      </div>
      {/*
       * 按钮单独还原成正常前景色：放在有语气色的提示条里，
       * outline 按钮会继承那个颜色，变成灰底配黄字。
       */}
      {action ? <div className="flex shrink-0 flex-wrap items-center gap-2 text-foreground">{action}</div> : null}
    </div>
  );
}

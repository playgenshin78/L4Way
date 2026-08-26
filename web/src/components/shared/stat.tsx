import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * 指标的唯一表现形式。
 * size="lg" 是页面顶部的主指标卡；size="sm" 是详情里的紧凑读数。
 * 数字一律走 metric / heading 字号加 tabular-nums，同一种信息在任何页面分量相同。
 */
export function Stat({
  label,
  value,
  note,
  icon: Icon,
  tone = "default",
  size = "lg",
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  note?: ReactNode;
  icon?: LucideIcon;
  tone?: "default" | "accent";
  size?: "lg" | "sm";
  className?: string;
}) {
  if (size === "sm") {
    return (
      <div className={cn("rounded-lg border bg-muted/50 px-3 py-2.5", className)}>
        <p className="text-label uppercase text-muted-foreground">{label}</p>
        <p className="mt-1 font-mono text-body font-semibold tabular-nums">{value}</p>
        {note ? <p className="mt-1 text-label normal-case text-muted-foreground">{note}</p> : null}
      </div>
    );
  }

  return (
    <div className={cn("rounded-xl border bg-card p-card shadow-raised", className)}>
      <div className="flex items-start justify-between gap-3">
        <p className="text-label uppercase text-muted-foreground">{label}</p>
        {Icon ? (
          <span className={cn("rounded-md p-1.5", tone === "accent" ? "bg-primary-soft text-primary-ink" : "bg-muted text-muted-foreground")}>
            <Icon className="size-4" aria-hidden />
          </span>
        ) : null}
      </div>
      <p className="mt-2.5 text-metric tabular-nums">{value}</p>
      {note ? <p className="mt-2 text-body-sm text-muted-foreground">{note}</p> : null}
    </div>
  );
}

/** 一排指标。columns 决定桌面端列数，窄屏一律两列。 */
export function StatGroup({
  children,
  columns = 4,
  className,
}: {
  children: ReactNode;
  columns?: 2 | 3 | 4;
  className?: string;
}) {
  const grid = { 2: "sm:grid-cols-2", 3: "sm:grid-cols-3", 4: "sm:grid-cols-2 xl:grid-cols-4" }[columns];
  return <div className={cn("grid grid-cols-1 gap-field", grid, className)}>{children}</div>;
}

/** 紧凑读数条：一个带边框的容器里横排若干 label + 数字，用于列表页顶部的当前页统计。 */
export function StatBar({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("grid grid-cols-3 gap-field rounded-xl border bg-card p-card shadow-raised", className)}>{children}</div>
  );
}

export function StatBarItem({ label, value, tone = "default" }: { label: ReactNode; value: ReactNode; tone?: "default" | "warn" | "danger" }) {
  const valueTone = { default: "", warn: "text-warn-ink", danger: "text-danger-ink" }[tone];
  return (
    <div>
      <p className="text-label uppercase text-muted-foreground">{label}</p>
      <p className={cn("mt-1.5 text-title tabular-nums", valueTone)}>{value}</p>
    </div>
  );
}

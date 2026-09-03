import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * 键值对的统一写法。取代全站散落的内联 <dl><dt><dd>。
 * columns=2 时窄屏自动退回单列。
 */
export function DescriptionList({
  children,
  columns = 2,
  className,
}: {
  children: ReactNode;
  columns?: 1 | 2;
  className?: string;
}) {
  return (
    <dl className={cn("grid gap-x-6 gap-y-field", columns === 2 && "sm:grid-cols-2", className)}>
      {children}
    </dl>
  );
}

export function DescriptionItem({
  term,
  children,
  mono = false,
  className,
}: {
  term: ReactNode;
  children: ReactNode;
  /** 技术值（地址、ID、版本号）用等宽并允许换行 */
  mono?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <dt className="text-label text-muted-foreground">{term}</dt>
      <dd className={cn("mt-1 text-body", mono && "font-mono text-data tabular-nums break-all")}>{children}</dd>
    </div>
  );
}

/** 左右对齐的行式键值对，用于窄抽屉里的摘要 */
export function DescriptionRow({ term, children }: { term: ReactNode; children: ReactNode }) {
  return (
    /* 值可能是圆点+文字或徽章，基线对齐会把它们拽到 term 的基线上 */
    <div className="flex items-center justify-between gap-4 text-body">
      <dt className="shrink-0 text-muted-foreground">{term}</dt>
      <dd className="min-w-0 text-right">{children}</dd>
    </div>
  );
}

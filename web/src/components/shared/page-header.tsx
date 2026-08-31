import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * 页面标题只由这里的 <h1> 承担，顶栏那份重复的 <h2> 已经换成面包屑。
 * description 保持在 68ch 以内，超过就说明这段话应该收进正文或帮助里。
 */
export function PageHeader({
  title,
  description,
  actions,
  className,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex items-start justify-between gap-field", className)}>
      <div className="min-w-0 space-y-1.5">
        <h1 className="text-title">{title}</h1>
        {description ? <p className="max-w-[68ch] text-body-sm text-muted-foreground">{description}</p> : null}
      </div>
      {/* 标题和主按钮同一行：窄屏下各占一行会白白吃掉一屏 60px */}
      {actions ? <div className="flex shrink-0 items-center gap-inline">{actions}</div> : null}
    </div>
  );
}

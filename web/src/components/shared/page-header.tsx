import type { ReactNode } from "react";

import { cn } from "@/lib/utils";
import { QueryFeedback, type QueryFeedbackState } from "./query-feedback";

/**
 * 页面标题只由这里的 <h1> 承担，顶栏那份重复的 <h2> 已经换成面包屑。
 * description 保持在 68ch 以内，超过就说明这段话应该收进正文或帮助里。
 */
export function PageHeader({
  title,
  description,
  actions,
  className,
  query,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
  query?: QueryFeedbackState;
}) {
  return (
    <div className={cn("space-y-3", className)}>
      <div className="flex flex-wrap items-start justify-between gap-field">
        <div className="min-w-0 space-y-1.5">
          <h1 className="text-title">{title}</h1>
          {description ? <p className="max-w-[68ch] text-body-sm text-muted-foreground">{description}</p> : null}
        </div>
        {/* 短标题与主操作并排，空间不足时允许换行，避免按钮挤出手机屏幕。 */}
        {actions ? <div className="flex max-w-full shrink-0 flex-wrap items-center gap-inline">{actions}</div> : null}
      </div>
      {query ? <QueryFeedback query={query} /> : null}
    </div>
  );
}

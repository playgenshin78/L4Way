import { RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api/client";
import { cn, formatDateTime } from "@/lib/utils";

export interface QueryFeedbackState {
  isPending: boolean;
  isError: boolean;
  isFetching?: boolean;
  dataUpdatedAt?: number;
  error: unknown;
  refetch: () => unknown;
}

/** 最近读取时间属于这份数据，不能拿浏览器在线状态或当前时钟代替。 */
export function QueryFeedback({ query, className }: { query: QueryFeedbackState; className?: string }) {
  if (query.isPending) return null;
  return (
    <div className={cn("flex flex-wrap items-center justify-between gap-2 text-body-sm text-muted-foreground", className)}>
      <div className="min-w-0" role={query.isError ? "alert" : undefined}>
        {query.isError ? (
          <>
            <span className="font-medium text-danger-ink">刷新失败</span>
            <span> · {query.dataUpdatedAt ? "正在显示上次读取的数据，当前状态未确认。" : "尚未取得数据。"}</span>
            {query.error instanceof ApiError ? <p className="mt-1 break-words">{query.error.message}</p> : null}
          </>
        ) : query.dataUpdatedAt ? (
          <span>最近读取 <time dateTime={new Date(query.dataUpdatedAt).toISOString()} className="tabular-nums">{formatDateTime(new Date(query.dataUpdatedAt).toISOString())}</time></span>
        ) : <span>数据状态</span>}
      </div>
      <Button variant="ghost" size="sm" className="shrink-0" disabled={query.isFetching} onClick={() => void query.refetch()} aria-label="刷新当前数据">
        <RefreshCw className={cn(query.isFetching && "animate-spin")} aria-hidden />
        {query.isFetching ? "正在刷新" : "刷新"}
      </Button>
    </div>
  );
}

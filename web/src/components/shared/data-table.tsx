import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { EmptyState } from "@/components/shared/empty-state";
import { ErrorState } from "@/components/shared/error-state";
import { QueryFeedback, type QueryFeedbackState } from "@/components/shared/query-feedback";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";

/** 骨架高度按真实行高取值，避免加载完成时整页跳一下 */
const rowHeights = {
  compact: "h-12",
  default: "h-[4.5rem]",
} as const;

export type DataTableQuery = QueryFeedbackState;

/**
 * 列表页的「加载 / 错误 / 空 / 表格 / 分页」五分支合同。
 *
 * 原来转发、节点、线路、审计、租户、流量六个页面各写了一遍同样的三元链，
 * 骨架尺寸、空态措辞和错误重试各不相同。这里收成一处。
 */
export function DataTable({
  query,
  isEmpty,
  empty,
  toolbar,
  pagination,
  skeletonRows = 5,
  rowHeight = "default",
  children,
  className,
}: {
  query: DataTableQuery;
  isEmpty: boolean;
  empty: { icon: LucideIcon; title: string; description?: string; action?: ReactNode };
  toolbar?: ReactNode;
  pagination?: ReactNode;
  skeletonRows?: number;
  rowHeight?: keyof typeof rowHeights;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Card className={cn("overflow-hidden", className)}>
      {toolbar ? <div className="flex flex-col gap-inline border-b bg-muted/40 p-3 lg:flex-row lg:items-center">{toolbar}</div> : null}

      {query.isPending ? (
        <div className="flex flex-col gap-inline p-card" aria-busy="true" aria-label="加载中">
          {Array.from({ length: skeletonRows }).map((_, index) => (
            <Skeleton key={index} className={cn("w-full", rowHeights[rowHeight])} />
          ))}
        </div>
      ) : query.isError && !query.dataUpdatedAt ? (
        <div className="p-card">
          <ErrorState error={query.error} onRetry={query.refetch} />
        </div>
      ) : (
        <>
          <QueryFeedback query={query} className="border-b px-3 py-1.5" />
          {isEmpty ? (
            <div className="p-card">
              <EmptyState icon={empty.icon} title={empty.title} description={empty.description} action={empty.action} />
            </div>
          ) : children}
          {/* 删除最后一行后也要保留分页入口，否则用户会困在一个空页。 */}
          {pagination ? <div className="border-t px-3">{pagination}</div> : null}
        </>
      )}
    </Card>
  );
}

/**
 * 全站统一的列表行语法：点击行 = 打开详情。
 *
 * 行本身保持 <tr> 语义，不加 role="button" 也不加 tabIndex——那样会毁掉表格的
 * 行/列关系，而且没有可见聚焦样式时键盘用户根本不知道自己停在哪里。
 * 键盘可达性由主单元格里的 RowOpenButton 承担，行上的点击只是鼠标便利。
 */
export function ClickableTableRow({
  onOpen,
  label,
  children,
  className,
}: {
  onOpen: () => void;
  /** 整行的可访问名称，例如「查看租户 Acme」 */
  label?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <TableRow
      onClick={onOpen}
      aria-label={label}
      className={cn("cursor-pointer has-[:focus-visible]:bg-muted/60", className)}
    >
      {children}
    </TableRow>
  );
}

/** 主单元格里的可聚焦入口，承担这一行的可访问名称 */
export function RowOpenButton({
  onOpen,
  label,
  children,
  className,
}: {
  onOpen: () => void;
  /** 读屏用的完整说明，例如「查看节点 hk-edge-01 详情」 */
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={(event) => {
        event.stopPropagation();
        onOpen();
      }}
      className={cn(
        "rounded-sm text-left font-medium transition-colors hover:text-primary-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card",
        className,
      )}
    >
      {children}
    </button>
  );
}

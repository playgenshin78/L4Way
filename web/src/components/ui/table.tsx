import * as React from "react";

import { cn } from "@/lib/utils";

const Table = React.forwardRef<HTMLTableElement, React.HTMLAttributes<HTMLTableElement>>(
  ({ className, ...props }, ref) => (
    /*
     * table-host 必须挂在表格自己的容器上，不能只挂在 DataTable 里——
     * 否则任何直接用 <Table> 的页面（审计、流量）都拿不到窄屏卡片模式，
     * 表格会在手机上横向滚动。
     */
    <div className="table-host relative w-full overflow-auto">
      <table ref={ref} className={cn("w-full caption-bottom text-body", className)} {...props} />
    </div>
  ),
);
Table.displayName = "Table";

const TableHeader = React.forwardRef<HTMLTableSectionElement, React.HTMLAttributes<HTMLTableSectionElement>>(
  ({ className, ...props }, ref) => <thead ref={ref} className={cn("[&_tr]:border-b", className)} {...props} />,
);
TableHeader.displayName = "TableHeader";

const TableBody = React.forwardRef<HTMLTableSectionElement, React.HTMLAttributes<HTMLTableSectionElement>>(
  ({ className, ...props }, ref) => (
    <tbody ref={ref} className={cn("[&_tr:last-child]:border-0", className)} {...props} />
  ),
);
TableBody.displayName = "TableBody";

const TableRow = React.forwardRef<HTMLTableRowElement, React.HTMLAttributes<HTMLTableRowElement>>(
  ({ className, ...props }, ref) => (
    <tr
      ref={ref}
      className={cn(
        /*
         * 行高固定，单元格一律不换行。
         * 只要有一个单元格允许换行，塞进去的第三个徽章就会把整行撑成两行，
         * 表格立刻变得参差不齐——这是反复出问题的地方，所以在原语上锁死。
         * 窄屏卡片模式（responsive-card-table）会在 CSS 里显式解除这两条限制。
         */
        "h-14 border-b transition-colors hover:bg-muted/60 data-[state=selected]:bg-muted",
        /*
         * 只锁不换行——那才是行高变化的原因。
         * 不要在这里统一 overflow-hidden：它会把超出列宽的徽章右半边直接切掉
         * （TCP 标签就是这么被吃掉的）。需要截断的文字单元格自己加 truncate。
         */
        "[&>td]:whitespace-nowrap",
        className,
      )}
      {...props}
    />
  ),
);
TableRow.displayName = "TableRow";

const TableHead = React.forwardRef<HTMLTableCellElement, React.ThHTMLAttributes<HTMLTableCellElement>>(
  ({ className, ...props }, ref) => (
    <th
      ref={ref}
      className={cn(
        "h-11 whitespace-nowrap px-3 text-left align-middle text-label text-muted-foreground [&:has([role=checkbox])]:pr-0",
        className,
      )}
      {...props}
    />
  ),
);
TableHead.displayName = "TableHead";

const TableCell = React.forwardRef<HTMLTableCellElement, React.TdHTMLAttributes<HTMLTableCellElement>>(
  ({ className, ...props }, ref) => (
    <td ref={ref} className={cn("px-3 align-middle [&:has([role=checkbox])]:pr-0", className)} {...props} />
  ),
);
TableCell.displayName = "TableCell";

export { Table, TableHeader, TableBody, TableHead, TableRow, TableCell };

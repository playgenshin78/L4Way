import { ChevronRight } from "lucide-react";
import { Link } from "react-router";

import { cn } from "@/lib/utils";

export interface Crumb {
  label: string;
  /** 省略表示当前位置，不渲染链接 */
  to?: string;
}

/**
 * 顶栏的位置指示。取代原来那个和页面 h1 重复的 <h2>——
 * 它既不产生新信息，又让标题层级变成 h2 在 h1 之前。
 * 深层页面（例如租户详情）的返回路径也由这里提供。
 */
export function Breadcrumb({ items, className }: { items: Crumb[]; className?: string }) {
  /*
   * 只有一段时不渲染：那一段必然和页面 h1 是同一个词，
   * 顶栏写一遍、标题再写一遍，中间隔 90px，纯属重复。
   * 面包屑的价值在"告诉你怎么回去"，所以它只在真的有上一层时出现。
   */
  if (items.length < 2) return null;
  return (
    <nav aria-label="面包屑" className={cn("min-w-0", className)}>
      <ol className="flex min-w-0 items-center gap-1 text-body-sm">
        {items.map((crumb, index) => {
          const isLast = index === items.length - 1;
          return (
            <li key={`${crumb.label}-${index}`} className="flex min-w-0 items-center gap-1">
              {index > 0 ? <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden /> : null}
              {crumb.to && !isLast ? (
                <Link
                  to={crumb.to}
                  className="shrink-0 rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                >
                  {crumb.label}
                </Link>
              ) : (
                <span className="truncate font-medium text-foreground" aria-current={isLast ? "page" : undefined}>
                  {crumb.label}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

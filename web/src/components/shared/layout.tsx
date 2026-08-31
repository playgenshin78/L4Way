import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * 布局原语：兄弟元素之间的间距由容器用 gap 发放，不要在子元素上写 mt-*。
 * 四档节奏——section 24 / card 20 / field 12 / inline 8。
 */
export function Stack({
  children,
  gap = "field",
  className,
  as: Tag = "div",
}: {
  children: ReactNode;
  gap?: "section" | "card" | "field" | "inline";
  className?: string;
  as?: "div" | "section" | "form";
}) {
  const gapClass = {
    section: "gap-section",
    card: "gap-card",
    field: "gap-field",
    inline: "gap-inline",
  }[gap];
  return <Tag className={cn("flex flex-col", gapClass, className)}>{children}</Tag>;
}

/** 页面主体：各区块之间统一 section 节奏 */
export function PageBody({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("flex flex-col gap-section", className)}>{children}</div>;
}

/** 带标题的内容区块 */
export function Section({
  title,
  description,
  actions,
  children,
  className,
  headingLevel: Heading = "h2",
}: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  headingLevel?: "h2" | "h3";
}) {
  return (
    <section className={cn("flex flex-col gap-field", className)}>
      {title || actions ? (
        <div className="flex flex-wrap items-start justify-between gap-field">
          <div className="min-w-0">
            {title ? <Heading className="text-heading">{title}</Heading> : null}
            {description ? <p className="mt-1 text-body-sm text-muted-foreground">{description}</p> : null}
          </div>
          {actions ? <div className="flex shrink-0 flex-wrap items-center gap-inline">{actions}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}

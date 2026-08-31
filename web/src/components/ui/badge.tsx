import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

/*
 * 每个语气用 surface / ink / line 三个独立 token，不再让同一个颜色
 * 既当 10% 底色又当文字色——那样在浅色模式下永远达不到 4.5:1。
 */
const badgeVariants = cva(
  "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2 py-0.5 text-label transition-colors focus:outline-none",
  {
    variants: {
      variant: {
        default: "border-primary-line bg-primary-soft text-primary-ink",
        secondary: "border-border bg-muted text-muted-foreground",
        success: "border-ok-line bg-ok-surface text-ok-ink",
        warning: "border-warn-line bg-warn-surface text-warn-ink",
        destructive: "border-danger-line bg-danger-surface text-danger-ink",
        info: "border-info-line bg-info-surface text-info-ink",
        outline: "border-border text-foreground",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

export interface BadgeProps extends React.HTMLAttributes<HTMLDivElement>, VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return <div className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { Badge, badgeVariants };

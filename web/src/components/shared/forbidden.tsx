import { ShieldX } from "lucide-react";
import { Link } from "react-router";

import { Button } from "@/components/ui/button";

/**
 * 403 页面：前端路由守卫仅用于体验，真正的权限边界在后端。
 */
export function ForbiddenPage() {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 px-6 text-center">
      <div className="rounded-full border border-danger-line bg-danger-surface p-4">
        <ShieldX className="size-6 text-danger-ink" aria-hidden />
      </div>
      <h1 className="text-heading text-[1.125rem]">没有访问权限</h1>
      <p className="max-w-sm text-body-sm text-muted-foreground">
        当前账号无权查看此页面。如需访问，请联系管理员调整权限。
      </p>
      <Button asChild variant="outline" className="mt-2">
        <Link to="/">返回首页</Link>
      </Button>
    </div>
  );
}

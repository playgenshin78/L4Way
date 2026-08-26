import { Settings2 } from "lucide-react";

import { TenantStatusBadge } from "@/components/shared/status-badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { Tenant } from "@/lib/api/types";
import { formatDate, formatDateTime } from "@/lib/utils";

export function TenantDetailSheet({
  tenant,
  open,
  onOpenChange,
  onManage,
}: {
  tenant: Tenant | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onManage: (tenant: Tenant) => void;
}) {
  if (!tenant) return null;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <span>{tenant.display_name}</span>
            <TenantStatusBadge status={tenant.status} />
          </SheetTitle>
          <SheetDescription>@{tenant.username}</SheetDescription>
        </SheetHeader>

        <div className="mt-5 space-y-5">
          <section>
            <h3 className="mb-2 text-body-sm font-medium text-foreground">账号概况</h3>
            <dl className="space-y-2 text-body">
              <div className="flex justify-between gap-4">
                <dt className="text-muted-foreground">转发数量</dt>
                <dd className="tabular-nums">{tenant.forwards_count}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-muted-foreground">到期时间</dt>
                <dd>{tenant.expires_at ? formatDate(tenant.expires_at) : "长期有效"}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-muted-foreground">创建时间</dt>
                <dd>{formatDateTime(tenant.created_at)}</dd>
              </div>
            </dl>
          </section>

          <Separator />

          <section>
            <h3 className="mb-2 text-body-sm font-medium text-foreground">权限与限额</h3>
            <p className="text-body-sm text-muted-foreground">
              线路决定客户端访问地址和可用端口范围；这里管理账号状态、协议、流量、带宽和目标地址限制。
            </p>
          </section>

          <Separator />

          <section>
            <Button className="w-full" onClick={() => onManage(tenant)}>
              <Settings2 aria-hidden />
              管理租户设置
            </Button>
            <p className="mt-2 text-body-sm text-muted-foreground">
              可用线路请在“线路”中分配，账号权限和密码在完整设置页中管理。
            </p>
          </section>
        </div>
      </SheetContent>
    </Sheet>
  );
}

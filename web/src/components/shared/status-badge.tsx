import { Badge } from "@/components/ui/badge";
import type { TenantStatus } from "@/lib/api/types";

const tenantMap: Record<TenantStatus, { label: string; variant: "success" | "secondary" }> = {
  active: { label: "正常", variant: "success" },
  disabled: { label: "已禁用", variant: "secondary" },
};

export function TenantStatusBadge({ status }: { status: TenantStatus }) {
  const m = tenantMap[status];
  return <Badge variant={m.variant}>{m.label}</Badge>;
}

import { StatusDot } from "@/components/shared/resource-state";
import type { TenantStatus } from "@/lib/api/types";

const tenantMap: Record<TenantStatus, { label: string; tone: "ok" | "warn" }> = {
  active: { label: "正常", tone: "ok" },
  disabled: { label: "已禁用", tone: "warn" },
};

/** 行首的健康圆点：和转发、线路的第一列是同一个东西 */
export function TenantStatusDot({ status }: { status: TenantStatus }) {
  const m = tenantMap[status];
  return (
    <span
      className="inline-flex size-4 items-center justify-center rounded-full"
      aria-label={`状态：${m.label}`}
      title={m.label}
    >
      <StatusDot tone={m.tone} className="size-2" />
    </span>
  );
}

/**
 * 圆点 + 文字，不用徽章。
 * 一个满是「正常」的列表如果每行都盖一枚色块，色块就不再代表「注意这里」；
 * 而且租户只有正常/已禁用两态，一个点加两个字就说完了。
 */
export function TenantStatusBadge({
  status,
  plain = false,
}: {
  status: TenantStatus;
  /**
   * 只写字，不画点。给行首已经有圆点的表用（租户列表）：
   * 那颗点和这里的点是同一件事，一行画两遍读起来像两个状态。
   * 和 StatusSummary 的 plain 是同一套语义。
   */
  plain?: boolean;
}) {
  const m = tenantMap[status];
  if (plain) {
    return <span className="text-body-sm">{m.label}</span>;
  }
  return (
    <span className="inline-flex items-center gap-2 text-body-sm">
      <StatusDot tone={m.tone} />
      {m.label}
    </span>
  );
}

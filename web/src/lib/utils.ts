import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/**
 * 字号刻度必须报备给 tailwind-merge，否则 `text-body-sm` 这种它没见过的名字
 * 会被当成文字颜色，和真正的颜色互相顶掉。
 * 具体踩过的坑：Button 的 default 变体带 `text-primary-foreground`，
 * size="sm" 带 `text-body-sm`，后者排在后面，于是主按钮的白字被合并掉、
 * 变成继承来的深色墨——蓝底深字，对比度 4.16:1 不合格。
 * 往 tailwind.config.ts 的 fontSize 里加新档时，这里也要同步加。
 */
const twMerge = extendTailwindMerge({
  extend: {
    /*
     * 间距刻度同理，而且这一条更隐蔽：tailwind-merge 不认识 card / field 这些名字，
     * 就不会把 `p-card` 和基类里的 `pt-0` 判成同一组，两个类一起留在 class 上，
     * 最后由样式表里的先后顺序决定——`pt-0` 排在后面，于是赢了。
     * 具体踩过的坑：<CardContent className="p-card"> 合并出 "p-card pt-0 p-card"，
     * 节点详情页「协议拦截策略」的标题因此贴着卡片上边缘，只剩 1px。
     */
    theme: {
      spacing: ["section", "card", "field", "inline"],
    },
    classGroups: {
      "font-size": [{ text: ["display", "metric", "title", "heading", "body", "body-sm", "label", "data"] }],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "-";
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  const i = Math.min(Math.floor(Math.log2(bytes) / 10), units.length - 1);
  const value = bytes / 2 ** (10 * i);
  return `${value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${units[i]}`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" });
}

export function formatRelative(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const diff = Date.now() - d.getTime();
  const abs = Math.abs(diff);
  const rtf = new Intl.RelativeTimeFormat("zh-CN", { numeric: "auto" });
  if (abs < 60_000) return "刚刚";
  if (abs < 3_600_000) return rtf.format(Math.round(-diff / 60_000), "minute");
  if (abs < 86_400_000) return rtf.format(Math.round(-diff / 3_600_000), "hour");
  if (abs < 30 * 86_400_000) return rtf.format(Math.round(-diff / 86_400_000), "day");
  return formatDate(iso);
}

export function formatDuration(seconds: number): string {
  const d = Math.floor(seconds / 86_400);
  const h = Math.floor((seconds % 86_400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d} 天 ${h} 小时`;
  if (h > 0) return `${h} 小时 ${m} 分钟`;
  return `${m} 分钟`;
}

export function daysUntil(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return Math.ceil((d.getTime() - Date.now()) / 86_400_000);
}

export function randomId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

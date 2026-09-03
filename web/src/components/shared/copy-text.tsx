import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { cn } from "@/lib/utils";

/**
 * 可点击复制的文字本身。
 *
 * 表格里不再放复制图标：每行一个小图标是整张表最密集、也最不重要的重复元素，
 * 而它旁边那串地址才是用户真正想要的东西。直接点文字就复制。
 *
 * 用 <button> 而不是给 <span> 挂 onClick：键盘要能停下来、回车要能触发，
 * 读屏也要知道这是个动作而不是一段普通文本。
 */
export function CopyText({
  value,
  label,
  className,
  title,
}: {
  /** 实际写进剪贴板的内容 */
  value: string;
  /** 读屏用的说明，例如「复制访问地址 203.0.113.10」 */
  label: string;
  className?: string;
  title?: string;
  }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      // 剪贴板 API 在非安全上下文不可用，退回到旧写法
      const area = document.createElement("textarea");
      area.value = value;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      document.execCommand("copy");
      document.body.removeChild(area);
    }
    setCopied(true);
    toast.success(`已复制 ${value}`);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  }

  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        void copy();
      }}
      aria-label={label}
      title={title ?? `${label}`}
      className={cn(
        /*
         * 平时看不出是按钮：这一列首先是要读的地址，其次才是能点的。
         * 悬停时给一层很淡的底和下划线，说明"这一段是可以单独拿走的"。
         */
        "rounded-sm underline-offset-4 transition-colors hover:text-primary-ink hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        copied && "text-ok-ink",
        className,
      )}
    >
      {copied ? "已复制" : value}
    </button>
  );
}

/**
 * 地址:端口。两段分开可点：点 IP 只复制 IP，点端口只复制端口。
 * 中间那个冒号不参与点击——它既不属于地址也不属于端口。
 */
export function CopyEndpoint({
  address,
  port,
  what,
  className,
}: {
  address: string;
  port: number;
  /** 出现在读屏说明里，例如「访问地址」「目标地址」 */
  what: string;
  className?: string;
}) {
  return (
    <span className={cn("technical-value inline-flex min-w-0 max-w-full items-center", className)}>
      <CopyText value={address} label={`复制${what}的地址 ${address}`} className="truncate" />
      <span className="text-muted-foreground" aria-hidden>:</span>
      <CopyText value={String(port)} label={`复制${what}的端口 ${port}`} className="shrink-0 tabular-nums" />
    </span>
  );
}

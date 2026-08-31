import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";

import { Button, type ButtonProps } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function CopyButton({
  text,
  label = "复制",
  size = "sm",
  variant = "outline",
  className,
  withLabel = false,
}: {
  text: string;
  label?: string;
  size?: ButtonProps["size"];
  variant?: ButtonProps["variant"];
  className?: string;
  /** 显示「复制」文字。表格行里保持 false，只出图标 */
  withLabel?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // 剪贴板 API 不可用（非安全上下文等）时的降级方案
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    setCopied(true);
    toast.success("已复制到剪贴板");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 2000);
  }

  /*
   * 默认只出图标：表格里每行一个写着「复制」的大按钮，会变成整张表最显眼的
   * 重复元素，而它是最不重要的东西。需要文字的地方（详情、结果页）传 withLabel。
   */
  if (!withLabel) {
    return (
      <Button
        type="button"
        size="icon"
        variant="ghost"
        className={cn("size-8 text-muted-foreground hover:text-foreground", className)}
        onClick={copy}
        aria-label={copied ? "已复制" : label}
        title={label}
      >
        {copied ? <Check aria-hidden className="text-ok-ink" /> : <Copy aria-hidden />}
      </Button>
    );
  }

  return (
    <Button type="button" size={size} variant={variant} className={className} onClick={copy} aria-live="polite">
      {copied ? <Check aria-hidden className="text-ok-ink" /> : <Copy aria-hidden />}
      {copied ? "已复制" : label}
    </Button>
  );
}

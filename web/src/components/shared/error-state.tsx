import { AlertCircle, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api/client";

export function ErrorState({
  error,
  onRetry,
  title = "加载失败",
}: {
  error: unknown;
  onRetry?: () => void;
  title?: string;
}) {
  const message =
    error instanceof ApiError
      ? error.message
      : "暂时无法加载内容，请稍后重试";

  return (
    <div
      role="alert"
      className="flex flex-col items-center justify-center gap-2 rounded-xl border border-danger-line bg-danger-surface px-6 py-12 text-center"
    >
      <AlertCircle className="h-5 w-5 text-danger-ink" aria-hidden />
      <p className="text-body-sm font-medium">{title}</p>
      <p className="max-w-md text-body-sm text-muted-foreground">{message}</p>
      {onRetry ? (
        <Button variant="outline" size="sm" className="mt-2" onClick={onRetry}>
          <RefreshCw aria-hidden />
          重试
        </Button>
      ) : null}
    </div>
  );
}

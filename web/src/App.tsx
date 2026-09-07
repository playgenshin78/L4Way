import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Toaster } from "sonner";

import { ThemeProvider, useTheme } from "@/components/shared/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCsrfToken, setUnauthorizedHandler } from "@/lib/api/client";
import { sessionKeys } from "@/features/auth/hooks";
import { clearSessionData } from "@/features/auth/session-cache";

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: 1,
        refetchOnWindowFocus: false,
        staleTime: 15_000,
      },
    },
  });
}

function ThemedToaster() {
  const { resolvedTheme } = useTheme();
  return (
    <Toaster
      theme={resolvedTheme}
      position="bottom-right"
      toastOptions={{
        classNames: {
          toast: "!rounded-lg !border !bg-popover !text-popover-foreground !shadow-overlay",
        },
      }}
    />
  );
}

/** 全局 401：清空会话缓存与内存 CSRF，由路由守卫跳转登录页 */
function UnauthorizedHandler() {
  const client = useQueryClient();
  useEffect(() => {
    setUnauthorizedHandler(() => {
      setCsrfToken("");
      clearSessionData(client);
      client.setQueryData(sessionKeys.me, null);
    });
    return () => setUnauthorizedHandler(null);
  }, [client]);
  return null;
}

export function AppProviders({ children }: { children: React.ReactNode }) {
  // 必须固定住：写成 client={makeQueryClient()} 时，只要将来有人在上层加一层状态，
  // 每次重渲染都会换一个新 client，整个查询缓存被静默丢弃。
  const [queryClient] = useState(makeQueryClient);

  return (
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delayDuration={200} skipDelayDuration={400}>
          <UnauthorizedHandler />
          {children}
        </TooltipProvider>
      </QueryClientProvider>
      <ThemedToaster />
    </ThemeProvider>
  );
}

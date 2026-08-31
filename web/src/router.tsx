import { lazy, Suspense, type ReactNode } from "react";
import { createBrowserRouter, Navigate } from "react-router";

import { AppShell } from "@/components/layout/app-shell";
import { PageBody } from "@/components/shared/layout";
import { Skeleton } from "@/components/ui/skeleton";
import { RequireAuth, RequireOwner } from "@/features/auth/guards";
import { LoginPage } from "@/features/auth/login-page";
import { useMe } from "@/features/auth/hooks";

const AccountPage = lazy(async () => ({ default: (await import("@/features/account/account-page")).AccountPage }));
const AuditPage = lazy(async () => ({ default: (await import("@/features/audit/audit-page")).AuditPage }));
const ForwardsPage = lazy(async () => ({ default: (await import("@/features/forwards/forwards-page")).ForwardsPage }));
const NodeDetailPage = lazy(async () => ({ default: (await import("@/features/nodes/node-detail-page")).NodeDetailPage }));
const NodesPage = lazy(async () => ({ default: (await import("@/features/nodes/nodes-page")).NodesPage }));
const OperationsPage = lazy(async () => ({ default: (await import("@/features/operations/operations-page")).OperationsPage }));
const OverviewPage = lazy(async () => ({ default: (await import("@/features/overview/overview-page")).OverviewPage }));
const SettingsPage = lazy(async () => ({ default: (await import("@/features/settings/settings-page")).SettingsPage }));
const TenantDetailPage = lazy(async () => ({ default: (await import("@/features/tenants/tenant-detail-page")).TenantDetailPage }));
const TenantsPage = lazy(async () => ({ default: (await import("@/features/tenants/tenants-page")).TenantsPage }));
const LinesPage = lazy(async () => ({ default: (await import("@/features/tunnels/tunnels-page")).LinesPage }));
const UsagePage = lazy(async () => ({ default: (await import("@/features/usage/usage-page")).UsagePage }));

/**
 * 页面级骨架：形状贴近真实页面（标题 + 一行指标 + 一张表），
 * 而不是把整页塌成一行「正在加载…」再弹回去。
 */
function DeferredPage({ children }: { children: ReactNode }) {
  return (
    <Suspense
      fallback={
        <PageBody aria-busy="true" aria-live="polite" aria-label="正在加载页面">
          <div className="flex flex-col gap-1.5">
            <Skeleton className="h-8 w-40" />
            <Skeleton className="h-5 w-full max-w-[34rem]" />
          </div>
          <div className="grid grid-cols-1 gap-field sm:grid-cols-2 xl:grid-cols-4">
            {Array.from({ length: 4 }).map((_, index) => (
              <Skeleton key={index} className="h-[8.5rem]" />
            ))}
          </div>
          <Skeleton className="h-80 w-full" />
        </PageBody>
      }
    >
      {children}
    </Suspense>
  );
}

function HomeRedirect() {
  const { data } = useMe();
  return <Navigate to={data?.account.role === "tenant" ? "/forwards" : "/overview"} replace />;
}

export const router = createBrowserRouter([
  { path: "/login", element: <LoginPage /> },
  {
    element: (
      <RequireAuth>
        <AppShell />
      </RequireAuth>
    ),
    children: [
      { path: "/", element: <HomeRedirect /> },
      { path: "/forwards", element: <DeferredPage><ForwardsPage /></DeferredPage> },
      { path: "/operations", element: <DeferredPage><OperationsPage /></DeferredPage> },
      {
        element: <RequireOwner />,
        children: [
          { path: "/overview", element: <DeferredPage><OverviewPage /></DeferredPage> },
          { path: "/nodes", element: <DeferredPage><NodesPage /></DeferredPage> },
          { path: "/nodes/:id", element: <DeferredPage><NodeDetailPage /></DeferredPage> },
          { path: "/lines", element: <DeferredPage><LinesPage /></DeferredPage> },
          { path: "/tenants", element: <DeferredPage><TenantsPage /></DeferredPage> },
          { path: "/tenants/:id", element: <DeferredPage><TenantDetailPage /></DeferredPage> },
          { path: "/audit", element: <DeferredPage><AuditPage /></DeferredPage> },
          { path: "/settings", element: <DeferredPage><SettingsPage /></DeferredPage> },
        ],
      },
      { path: "/usage", element: <DeferredPage><UsagePage /></DeferredPage> },
      { path: "/account", element: <DeferredPage><AccountPage /></DeferredPage> },
    ],
  },
  { path: "*", element: <HomeRedirect /> },
]);

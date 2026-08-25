import { lazy, Suspense, type ReactNode } from "react";
import { createBrowserRouter, Navigate } from "react-router";

import { AppShell } from "@/components/layout/app-shell";
import { RequireAuth, RequireOwner } from "@/features/auth/guards";
import { LoginPage } from "@/features/auth/login-page";
import { useMe } from "@/features/auth/hooks";

const AccountPage = lazy(async () => ({ default: (await import("@/features/account/account-page")).AccountPage }));
const AuditPage = lazy(async () => ({ default: (await import("@/features/audit/audit-page")).AuditPage }));
const ForwardsPage = lazy(async () => ({ default: (await import("@/features/forwards/forwards-page")).ForwardsPage }));
const NodesPage = lazy(async () => ({ default: (await import("@/features/nodes/nodes-page")).NodesPage }));
const OperationsPage = lazy(async () => ({ default: (await import("@/features/operations/operations-page")).OperationsPage }));
const OverviewPage = lazy(async () => ({ default: (await import("@/features/overview/overview-page")).OverviewPage }));
const SettingsPage = lazy(async () => ({ default: (await import("@/features/settings/settings-page")).SettingsPage }));
const TenantDetailPage = lazy(async () => ({ default: (await import("@/features/tenants/tenant-detail-page")).TenantDetailPage }));
const TenantsPage = lazy(async () => ({ default: (await import("@/features/tenants/tenants-page")).TenantsPage }));
const LinesPage = lazy(async () => ({ default: (await import("@/features/tunnels/tunnels-page")).LinesPage }));
const UsagePage = lazy(async () => ({ default: (await import("@/features/usage/usage-page")).UsagePage }));

function DeferredPage({ children }: { children: ReactNode }) {
  return (
    <Suspense
      fallback={(
        <div className="flex min-h-40 items-center justify-center text-sm text-muted-foreground" role="status" aria-live="polite">
          正在加载页面…
        </div>
      )}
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

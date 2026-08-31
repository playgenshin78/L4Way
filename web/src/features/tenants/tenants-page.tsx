import { Plus, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";

import { ClickableTableRow, DataTable, RowOpenButton } from "@/components/shared/data-table";
import { DataTablePagination } from "@/components/shared/data-table-pagination";
import { PageBody } from "@/components/shared/layout";
import { PageHeader } from "@/components/shared/page-header";
import { TenantStatusBadge } from "@/components/shared/status-badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Tenant } from "@/lib/api/types";
import { cn, daysUntil, formatBytes, formatDate, formatRelative } from "@/lib/utils";
import { CreateTenantDialog } from "./create-tenant-dialog";
import { useTenants } from "./hooks";

export function TenantsPage() {
  const navigate = useNavigate();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const tenants = useTenants(true, { page, page_size: pageSize });
  const [createOpen, setCreateOpen] = useState(false);

  /* 点行直接进详情页，和节点一致。原来中间还隔着一个抽屉，
   * 而那个抽屉里唯一能做的事就是「去详情页」——一次多余的点击。 */
  const open = (tenant: Tenant) => navigate(`/tenants/${tenant.id}`);

  const items = tenants.data?.items ?? [];
  const total = tenants.data?.total ?? 0;

  useEffect(() => {
    const lastPage = Math.max(1, Math.ceil(total / pageSize));
    if (page > lastPage) setPage(lastPage);
  }, [page, pageSize, total]);

  return (
    <PageBody>
      <PageHeader
        title="租户"
        actions={
          <Button onClick={() => setCreateOpen(true)}>
            <Plus aria-hidden />
            创建租户
          </Button>
        }
      />

      <DataTable
        query={tenants}
        isEmpty={items.length === 0 && total === 0}
        skeletonRows={3}
        rowHeight="compact"
        empty={{
          icon: Users,
          title: "还没有租户",
          description: "创建租户后，再通过线路分配可用的转发入口。",
          action: (
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <Plus aria-hidden />
              创建租户
            </Button>
          ),
        }}
        pagination={
          <DataTablePagination
            page={page}
            pageSize={pageSize}
            total={total}
            onPageChange={setPage}
            pageSizeOptions={[10, 20, 50]}
            onPageSizeChange={(nextPageSize) => {
              setPageSize(nextPageSize);
              setPage(1);
            }}
          />
        }
      >
        <Table className="responsive-card-table">
          <TableHeader>
            <TableRow>
              <TableHead>租户</TableHead>
              <TableHead>状态</TableHead>
              <TableHead className="text-right">转发数</TableHead>
              <TableHead className="text-right">线路数</TableHead>
              <TableHead>流量配额</TableHead>
              <TableHead>最近登录</TableHead>
              <TableHead>到期时间</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((tenant) => {
              const left = daysUntil(tenant.expires_at);
              const expiringSoon = left !== null && left <= 7;
              return (
                <ClickableTableRow key={tenant.id} onOpen={() => open(tenant)} label={`查看租户 ${tenant.display_name}`}>
                  <TableCell data-label="租户" data-card-primary="true">
                    <RowOpenButton onOpen={() => open(tenant)} label={`查看租户 ${tenant.display_name} 详情`}>
                      {tenant.display_name}
                    </RowOpenButton>
                    <div className="text-label normal-case text-muted-foreground">@{tenant.username}</div>
                  </TableCell>

                  <TableCell data-label="状态">
                    <TenantStatusBadge status={tenant.status} />
                  </TableCell>

                  <TableCell data-label="转发数" className="text-right tabular-nums">
                    {tenant.forwards_count}
                  </TableCell>

                  <TableCell data-label="线路数" className="text-right tabular-nums">
                    {tenant.lines_count ?? 0}
                  </TableCell>

                  <TableCell data-label="流量配额" className="text-body-sm text-muted-foreground">
                    {!tenant.quota_summary || tenant.quota_summary.mode === "unlimited"
                      ? "不限量"
                      : `${tenant.quota_summary.mode === "monthly" ? "每月" : "累计"} ${formatBytes(tenant.quota_summary.bytes)}`}
                  </TableCell>

                  <TableCell data-label="最近登录" className="text-body-sm text-muted-foreground" title={tenant.last_login_at ?? undefined}>
                    {tenant.last_login_at ? formatRelative(tenant.last_login_at) : "从未登录"}
                  </TableCell>

                  <TableCell data-label="到期时间">
                    {tenant.expires_at ? (
                      <span className={cn("text-body-sm", expiringSoon ? "font-medium text-danger-ink" : "text-muted-foreground")}>
                        {formatDate(tenant.expires_at)}
                        {left !== null ? `（${left} 天）` : ""}
                      </span>
                    ) : (
                      <span className="text-body-sm text-muted-foreground">长期有效</span>
                    )}
                  </TableCell>
                </ClickableTableRow>
              );
            })}
          </TableBody>
        </Table>
      </DataTable>

      <CreateTenantDialog open={createOpen} onOpenChange={setCreateOpen} />
    </PageBody>
  );
}

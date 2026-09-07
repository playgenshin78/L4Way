import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import * as api from "@/lib/api/tenants";
import { ApiError } from "@/lib/api/client";
import type { TenantCreateInput, TenantPasswordResetInput, TenantPolicyUpdate, TenantUpdateInput } from "@/lib/api/types";

const tenantKeys = {
  all: ["tenants"] as const,
  list: (page: number, pageSize: number) => ["tenants", "list", page, pageSize] as const,
  options: ["tenants", "options"] as const,
  detail: (id: string) => ["tenants", id] as const,
  policy: (id: string) => ["tenants", id, "policy"] as const,
};

export function useTenants(enabled = true, query: api.TenantListQuery = {}) {
  const page = query.page ?? 1;
  const pageSize = query.page_size ?? 20;
  return useQuery({ queryKey: tenantKeys.list(page, pageSize), queryFn: () => api.listTenants({ page, page_size: pageSize }), enabled, refetchInterval: 30_000 });
}

export function useAllTenants(enabled = true) {
  return useQuery({ queryKey: tenantKeys.options, queryFn: api.listAllTenants, enabled });
}

export function useTenant(id: string, enabled = true) {
  return useQuery({
    queryKey: tenantKeys.detail(id),
    queryFn: () => api.getTenant(id),
    enabled: enabled && Boolean(id),
  });
}

export function useTenantPolicy(id: string, enabled = true) {
  return useQuery({
    queryKey: tenantKeys.policy(id),
    queryFn: () => api.getTenantPolicy(id),
    enabled: enabled && Boolean(id),
  });
}

export function useCreateTenant() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: TenantCreateInput) => api.createTenant(input),
    onSuccess: (t) => {
      toast.success(`租户「${t.display_name}」已创建`);
      void qc.invalidateQueries({ queryKey: tenantKeys.all });
    },
  });
}

export function useUpdateTenant(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: TenantUpdateInput) => api.updateTenant(id, input),
    onSuccess: (t) => {
      toast.success("租户信息已更新");
      qc.setQueryData(tenantKeys.detail(id), t);
      void qc.invalidateQueries({ queryKey: tenantKeys.all });
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "操作失败"),
  });
}

export function useResetTenantPassword(id: string) {
  return useMutation({
    mutationFn: (input: TenantPasswordResetInput) => api.resetTenantPassword(id, input),
    onSuccess: () => toast.success("租户登录密码已重置"),
    onError: (error) => toast.error(error instanceof ApiError ? error.message : "重置密码失败"),
  });
}

export function useUpdateTenantPolicy(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: TenantPolicyUpdate) => api.updateTenantPolicy(id, input),
    onSuccess: (data) => {
      toast.success("权限设置已提交；关联转发变化正在同步");
      qc.setQueryData(tenantKeys.policy(id), data);
      void qc.invalidateQueries({ queryKey: tenantKeys.detail(id) });
      void qc.invalidateQueries({ queryKey: ["forwards"] });
      void qc.invalidateQueries({ queryKey: ["summary"] });
      void qc.invalidateQueries({ queryKey: ["operations"] });
    },
  });
}

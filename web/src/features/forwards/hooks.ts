import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { isResourceBusy } from "@/components/shared/resource-state";
import { ApiError } from "@/lib/api/client";
import * as api from "@/lib/api/forwards";
import type { ForwardCreateInput, ForwardListQuery, ForwardUpdateInput } from "@/lib/api/types";

const forwardKeys = {
  all: ["forwards"] as const,
  list: (query: ForwardListQuery) => ["forwards", "list", query] as const,
};

export function useForwards(query: ForwardListQuery) {
  return useQuery({
    queryKey: forwardKeys.list(query),
    queryFn: () => api.listForwards(query),
    placeholderData: (previous) => previous,
    refetchInterval: (result) => result.state.data?.items.some(isResourceBusy) ? 1_500 : 30_000,
  });
}

export function useForward(id: string | null) {
  return useQuery({
    queryKey: [...forwardKeys.all, "detail", id],
    queryFn: () => api.getForward(id!),
    enabled: Boolean(id),
    refetchInterval: (result) => isResourceBusy(result.state.data) ? 1_500 : 30_000,
  });
}

function invalidateForwardDependencies(queryClient: ReturnType<typeof useQueryClient>) {
  void queryClient.invalidateQueries({ queryKey: forwardKeys.all });
  void queryClient.invalidateQueries({ queryKey: ["nodes"] });
  void queryClient.invalidateQueries({ queryKey: ["lines"] });
  void queryClient.invalidateQueries({ queryKey: ["tenants"] });
  void queryClient.invalidateQueries({ queryKey: ["summary"] });
  void queryClient.invalidateQueries({ queryKey: ["operations"] });
}

export function useCreateForward() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: ForwardCreateInput) => api.createForward(input),
    onSuccess: () => {
      toast.success("创建请求已提交，正在等待节点确认");
      invalidateForwardDependencies(queryClient);
    },
  });
}

export function useUpdateForward() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: ForwardUpdateInput }) => api.updateForward(id, input),
    onSuccess: () => {
      toast.success("修改请求已提交，正在同步");
      invalidateForwardDependencies(queryClient);
    },
  });
}

export function useSetForwardEnabled() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, enabled, resourceVersion }: { id: string; enabled: boolean; resourceVersion: number }) =>
      api.setForwardEnabled(id, enabled, resourceVersion),
    onSuccess: (_forward, variables) => {
      toast.success(variables.enabled ? "恢复请求已提交，正在同步" : "暂停请求已提交，正在同步");
      invalidateForwardDependencies(queryClient);
    },
    onError: (error) => {
      toast.error(error instanceof ApiError ? error.message : "操作失败");
      invalidateForwardDependencies(queryClient);
    },
  });
}

export function useDeleteForward() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (params: api.DeleteForwardParams) => api.deleteForward(params),
    onSuccess: (result, variables) => {
      toast.success(
        result.idempotent
          ? "相同删除请求已存在，已打开当前清理状态"
          : variables.mode === "drain"
            ? "平滑删除请求已提交，转发正在排空现有连接"
            : "立即删除请求已提交，转发已退出活动列表，后台正在清理",
      );
      invalidateForwardDependencies(queryClient);
    },
    onError: (error) => {
      toast.error(error instanceof ApiError ? error.message : "删除失败");
      invalidateForwardDependencies(queryClient);
    },
  });
}

export function useCheckForwardTCP() {
  return useMutation({
    mutationFn: (forwardId: string) => api.checkForwardTCP(forwardId),
    onError: (error) => toast.error(error instanceof ApiError ? error.message : "TCP 检查失败"),
  });
}

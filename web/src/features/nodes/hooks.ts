import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { isResourceBusy } from "@/components/shared/resource-state";
import * as api from "@/lib/api/nodes";
import { ApiError } from "@/lib/api/client";
import type { InstallCommandRequest, NodeConfigurationUpdate, NodeProtocolBlocksUpdate } from "@/lib/api/types";

export const nodeKeys = {
  all: ["nodes"] as const,
  list: (query: api.NodeListQuery) => ["nodes", "list", query] as const,
  options: ["nodes", "options"] as const,
};

/** 节点属于管理员网络拓扑，仅 Owner 可读取。 */
export function useNodes(query: api.NodeListQuery = {}) {
  return useQuery({
    queryKey: nodeKeys.list(query),
    queryFn: () => api.listNodes(query),
    refetchInterval: (result) => result.state.data?.items.some(isResourceBusy) ? 1_500 : 30_000,
  });
}

export function useNodeOptions() {
  return useQuery({
    queryKey: nodeKeys.options,
    queryFn: api.listAllNodes,
    refetchInterval: (result) => result.state.data?.some(isResourceBusy) ? 1_500 : 30_000,
  });
}

export function useInstallCommand() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: InstallCommandRequest) => api.createInstallCommand(input),
    onSuccess: () => void qc.invalidateQueries({ queryKey: nodeKeys.all }),
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "生成安装命令失败"),
  });
}

export function useDeletePendingNode() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (nodeId: string) => api.deletePendingNode(nodeId),
    onSuccess: (_data, nodeId) => {
      toast.success(`删除请求已提交：${nodeId}`);
      void qc.invalidateQueries({ queryKey: nodeKeys.all });
      void qc.invalidateQueries({ queryKey: ["summary"] });
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "删除节点失败"),
  });
}

export function useUpdateNodeProtocolBlocks() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ nodeId, input }: { nodeId: string; input: NodeProtocolBlocksUpdate }) =>
      api.updateNodeProtocolBlocks(nodeId, input),
    onSuccess: async () => {
      toast.success("策略已提交，正在等待节点确认");
      await qc.invalidateQueries({ queryKey: nodeKeys.all });
    },
    onError: (e) => {
      toast.error(e instanceof ApiError ? e.message : "保存节点协议拦截失败");
      void qc.invalidateQueries({ queryKey: nodeKeys.all });
    },
  });
}

export function useUpdateNodeConfiguration() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ nodeId, input }: { nodeId: string; input: NodeConfigurationUpdate }) =>
      api.updateNodeConfiguration(nodeId, input),
    onSuccess: async () => {
      toast.success("节点配置已发布，正在等待节点确认");
      await qc.invalidateQueries({ queryKey: nodeKeys.all });
      void qc.invalidateQueries({ queryKey: ["summary"] });
      void qc.invalidateQueries({ queryKey: ["operations"] });
    },
    onError: (e) => {
      toast.error(e instanceof ApiError ? e.message : "保存节点配置失败");
      void qc.invalidateQueries({ queryKey: nodeKeys.all });
    },
  });
}

export function useUpgradeNode() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (nodeId: string) => api.upgradeNode(nodeId),
    onSuccess: () => {
      toast.success("升级请求已提交，正在等待节点确认");
      void qc.invalidateQueries({ queryKey: nodeKeys.all });
      void qc.invalidateQueries({ queryKey: ["operations"] });
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "升级 Agent 失败"),
  });
}

export function useUninstallNode() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (nodeId: string) => api.uninstallNode(nodeId),
    onSuccess: () => {
      toast.success("卸载请求已提交，正在等待节点确认");
      void qc.invalidateQueries({ queryKey: nodeKeys.all });
      void qc.invalidateQueries({ queryKey: ["operations"] });
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "卸载 Agent 失败"),
  });
}

export function useRevokeNode() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (nodeId: string) => api.revokeNode(nodeId),
    onSuccess: (_result, nodeId) => {
      toast.success(`吊销请求已提交：${nodeId}`);
      void qc.invalidateQueries({ queryKey: nodeKeys.all });
      void qc.invalidateQueries({ queryKey: ["operations"] });
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "吊销节点身份失败"),
  });
}

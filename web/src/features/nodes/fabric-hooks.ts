import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import * as api from "@/lib/api/fabric";
import { ApiError } from "@/lib/api/client";
import type { FabricConnectionCreateInput } from "@/lib/api/types";
import { lineKeys } from "@/features/tunnels/hooks";
import { nodeKeys } from "./hooks";

export const fabricKeys = {
  all: ["fabric-links"] as const,
};

function invalidateFabric(queryClient: ReturnType<typeof useQueryClient>) {
  void queryClient.invalidateQueries({ queryKey: fabricKeys.all });
  void queryClient.invalidateQueries({ queryKey: nodeKeys.all });
  void queryClient.invalidateQueries({ queryKey: lineKeys.all });
}

export function useFabricConnections(enabled = true) {
  return useQuery({ queryKey: fabricKeys.all, queryFn: api.listFabricConnections, enabled });
}

export function useCreateFabricConnection() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: FabricConnectionCreateInput) => api.createFabricConnection(input),
    onSuccess: () => {
      toast.success("节点连接已发布，正在等待两个节点确认");
      invalidateFabric(queryClient);
    },
    onError: (error) => toast.error(error instanceof ApiError ? error.message : "创建节点连接失败"),
  });
}

export function useDeleteFabricConnection() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, resourceVersion }: { id: string; resourceVersion: number }) => api.deleteFabricConnection(id, resourceVersion),
    onSuccess: () => {
      toast.success("节点连接已删除");
      invalidateFabric(queryClient);
    },
    onError: (error) => toast.error(error instanceof ApiError ? error.message : "删除节点连接失败"),
  });
}

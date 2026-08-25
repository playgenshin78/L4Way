import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { isResourceBusy } from "@/components/shared/resource-state";
import * as api from "@/lib/api/tunnels";
import { ApiError } from "@/lib/api/client";
import type { LineInput } from "@/lib/api/types";

export const lineKeys = {
	all: ["lines"] as const,
};

export function useLines(enabled = true) {
	return useQuery({
    queryKey: lineKeys.all,
    queryFn: api.listLines,
    enabled,
    refetchInterval: (result) => result.state.data?.some(isResourceBusy) ? 1_500 : false,
  });
}

function invalidateLines(queryClient: ReturnType<typeof useQueryClient>) {
	void queryClient.invalidateQueries({ queryKey: lineKeys.all });
  void queryClient.invalidateQueries({ queryKey: ["forwards"] });
  void queryClient.invalidateQueries({ queryKey: ["summary"] });
  void queryClient.invalidateQueries({ queryKey: ["operations"] });
}

export function useCreateLine() {
  const queryClient = useQueryClient();
  return useMutation({
	mutationFn: (input: LineInput) => api.createLine(input),
	onSuccess: (line) => {
		toast.success(`线路「${line.name}」创建请求已提交`);
		invalidateLines(queryClient);
	},
	onError: (error) => toast.error(error instanceof ApiError ? error.message : "创建线路失败"),
  });
}

export function useUpdateLine() {
  const queryClient = useQueryClient();
  return useMutation({
	mutationFn: ({ id, input }: { id: string; input: LineInput }) => api.updateLine(id, input),
	onSuccess: (line) => {
		toast.success(`线路「${line.name}」修改请求已提交`);
		invalidateLines(queryClient);
	},
	onError: (error) => toast.error(error instanceof ApiError ? error.message : "保存线路失败"),
  });
}

export function useDeleteLine() {
  const queryClient = useQueryClient();
  return useMutation({
	mutationFn: ({ id, resourceVersion }: { id: string; resourceVersion: number }) => api.deleteLine(id, resourceVersion),
	onSuccess: () => {
		toast.success("线路删除请求已提交");
		invalidateLines(queryClient);
	},
	onError: (error) => toast.error(error instanceof ApiError ? error.message : "删除线路失败"),
	});
}

// Internal compatibility aliases for modules not yet renamed on disk.
export const tunnelKeys = lineKeys;
export const useTunnels = useLines;
export const useCreateTunnel = useCreateLine;
export const useUpdateTunnel = useUpdateLine;
export const useDeleteTunnel = useDeleteLine;

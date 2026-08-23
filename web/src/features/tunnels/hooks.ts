import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import * as api from "@/lib/api/tunnels";
import { ApiError } from "@/lib/api/client";
import type { LineInput } from "@/lib/api/types";

export const lineKeys = {
	all: ["lines"] as const,
};

export function useLines(enabled = true) {
	return useQuery({ queryKey: lineKeys.all, queryFn: api.listLines, enabled });
}

function invalidateLines(queryClient: ReturnType<typeof useQueryClient>) {
	void queryClient.invalidateQueries({ queryKey: lineKeys.all });
  void queryClient.invalidateQueries({ queryKey: ["forwards"] });
}

export function useCreateLine() {
  const queryClient = useQueryClient();
  return useMutation({
	mutationFn: (input: LineInput) => api.createLine(input),
	onSuccess: (line) => {
		toast.success(`线路「${line.name}」已创建`);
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
		toast.success(`线路「${line.name}」已保存`);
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
		toast.success("线路已删除");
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

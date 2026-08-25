import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { isOperationTerminal } from "@/components/shared/resource-state";
import { ApiError } from "@/lib/api/client";
import { abandonOperation, listOperations } from "@/lib/api/operations";

export const operationKeys = { all: ["operations"] as const };

export function useOperations() {
  return useQuery({
    queryKey: operationKeys.all,
    queryFn: listOperations,
    refetchInterval: (query) => query.state.data?.some((operation) => !isOperationTerminal(operation.operation_status)) ? 1_500 : false,
  });
}

export function useAbandonOperation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (operationId: string) => abandonOperation(operationId),
    onSuccess: () => {
      toast.success("放弃清理请求已提交");
      void queryClient.invalidateQueries({ queryKey: operationKeys.all });
      void queryClient.invalidateQueries({ queryKey: ["summary"] });
      void queryClient.invalidateQueries({ queryKey: ["lines"] });
      void queryClient.invalidateQueries({ queryKey: ["nodes"] });
    },
    onError: (error) => toast.error(error instanceof ApiError ? error.message : "无法放弃清理任务"),
  });
}

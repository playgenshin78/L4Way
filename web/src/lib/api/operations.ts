import { request } from "./client";
import type { CleanupOperation, Operation, OperationsResponse } from "./types";

export async function listOperations(): Promise<Operation[]> {
  const result = await request<OperationsResponse>("/operations");
  return [...(result.cleanup_tasks ?? result.items ?? []), ...(result.rollouts ?? [])]
    .sort((first, second) => Date.parse(second.created_at) - Date.parse(first.created_at));
}

export function abandonOperation(id: string): Promise<CleanupOperation> {
  return request<CleanupOperation>(`/operations/${encodeURIComponent(id)}/abandon`, {
    method: "POST",
    body: { confirm_residual_rules: true },
  });
}

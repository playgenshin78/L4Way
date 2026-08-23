import { request } from "./client";
import type { FabricConnection, FabricConnectionCreateInput } from "./types";

export async function listFabricConnections(): Promise<FabricConnection[]> {
  const result = await request<{ items: FabricConnection[] }>("/fabric-links");
  return result.items ?? [];
}

export function createFabricConnection(input: FabricConnectionCreateInput) {
  return request<FabricConnection>("/fabric-links", { method: "POST", body: input });
}

export function deleteFabricConnection(id: string, resourceVersion: number) {
  return request<void>(`/fabric-links/${encodeURIComponent(id)}?resource_version=${resourceVersion}`, { method: "DELETE" });
}

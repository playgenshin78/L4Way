import { apiConfig, request } from "./client";
import type {
  L4WayNode,
  InstallCommand,
  InstallCommandRequest,
  NodeActionResponse,
  NodeConfigurationUpdate,
  NodeProtocolBlocksUpdate,
  Paginated,
} from "./types";

const emptyProtocolBlocks = () => ({ http: false, https: false, socks: false, tls: false });

export interface NodeListQuery {
  page?: number;
  page_size?: number;
}

function normalizeNode(node: L4WayNode): L4WayNode {
  return {
    ...node,
    labels: node.labels ?? [],
    listen_ips: node.listen_ips ?? [],
    forwards_count: node.forwards_count ?? 0,
    protocol_blocks: { ...emptyProtocolBlocks(), ...(node.protocol_blocks ?? {}) },
    resource_version: node.resource_version ?? 0,
    configured: node.configured ?? false,
    enabled: node.enabled ?? true,
    roles: node.roles ?? [],
    failure_domain: node.failure_domain ?? "",
    capacity: node.capacity ?? { max_forwards: 0 },
  };
}

/** 节点列表使用服务端分页；其他表单不传参数时仍会取得完整的常用节点列表。 */
export async function listNodes(query: NodeListQuery = {}): Promise<Paginated<L4WayNode>> {
  const page = Math.max(1, query.page ?? 1);
  const pageSize = Math.min(200, Math.max(1, query.page_size ?? 200));

  if (apiConfig.USE_MOCK) {
    const raw = await request<Paginated<L4WayNode>>(`/nodes?page=${page}&page_size=${pageSize}`);
    return { ...raw, items: raw.items.map(normalizeNode) };
  }

  const raw = await request<{ items: L4WayNode[]; total: number }>(
    `/nodes?limit=${pageSize}&offset=${(page - 1) * pageSize}`,
  );
  return {
    items: raw.items.map(normalizeNode),
    total: raw.total,
    page,
    page_size: pageSize,
  };
}

export async function createInstallCommand(input: InstallCommandRequest) {
  if (apiConfig.USE_MOCK) {
    return request<InstallCommand>("/nodes/install-command", { method: "POST", body: input });
  }
  const raw = await request<{
    node_id: string;
    token_id?: string;
    install_command: string;
    bundle_base64: string;
    expires_at: string;
  }>("/nodes/install-command", {
    method: "POST",
    body: { node_id: input.node_id, ttl_seconds: input.token_ttl_seconds },
  });
  return {
    node_id: raw.node_id,
    token_id: raw.token_id ?? raw.node_id,
    command: raw.install_command,
    bundle_base64: raw.bundle_base64,
    expires_at: raw.expires_at,
  } satisfies InstallCommand;
}

export function deletePendingNode(nodeId: string) {
  return request<void>(`/nodes/${encodeURIComponent(nodeId)}`, { method: "DELETE" });
}

export function updateNodeProtocolBlocks(nodeId: string, input: NodeProtocolBlocksUpdate) {
  return request<void>(`/nodes/${encodeURIComponent(nodeId)}/protocol-blocks`, { method: "PATCH", body: input });
}

export function updateNodeConfiguration(nodeId: string, input: NodeConfigurationUpdate) {
  return request<void>(`/nodes/${encodeURIComponent(nodeId)}/configuration`, { method: "PATCH", body: input });
}

export function upgradeNode(nodeId: string) {
  return request<NodeActionResponse>(`/nodes/${encodeURIComponent(nodeId)}/upgrade`, { method: "POST" });
}

export function uninstallNode(nodeId: string) {
  return request<NodeActionResponse>(`/nodes/${encodeURIComponent(nodeId)}/uninstall`, { method: "POST" });
}

export function revokeNode(nodeId: string) {
  return request<void>(`/nodes/${encodeURIComponent(nodeId)}/revoke`, { method: "POST" });
}

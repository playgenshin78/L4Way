import { apiConfig, request } from "./client";
import type {
  InstallCommand,
  InstallCommandRequest,
  L4WayNode,
  NodeActionResponse,
  NodeConfigurationResult,
  NodeConfigurationUpdate,
  NodeProtocolBlocksResult,
  NodeProtocolBlocksUpdate,
  Paginated,
  ResourceState,
} from "./types";

const emptyProtocolBlocks = () => ({ http: false, https: false, socks: false, tls: false });

export interface NodeListQuery {
  page?: number;
  page_size?: number;
}

function requireNodeState(node: Partial<ResourceState> & { id: string }) {
  if (
    typeof node.desired_status !== "string" ||
    typeof node.sync_status !== "string" ||
    typeof node.node_status !== "string" ||
    typeof node.reachability !== "string" ||
    typeof node.operation_status !== "string" ||
    !Array.isArray(node.allowed_actions) ||
    !Array.isArray(node.blocked_reasons)
  ) {
    throw new Error(`Controller returned node ${node.id} without the v2.0 resource state`);
  }
}

function normalizeNode(node: L4WayNode): L4WayNode {
  requireNodeState(node);
  return {
    ...node,
    agent_version: node.agent_version || null,
    labels: node.labels ?? [],
    listen_ips: node.listen_ips ?? [],
    line_bind_addresses: node.line_bind_addresses ?? [],
    observed_addresses: node.observed_addresses ?? [],
    forwards_count: node.forwards_count ?? 0,
    lines_count: node.lines_count ?? 0,
    protocol_blocks: { ...emptyProtocolBlocks(), ...(node.protocol_blocks ?? {}) },
    applied_protocol_blocks: node.applied_protocol_blocks
      ? { ...emptyProtocolBlocks(), ...node.applied_protocol_blocks }
      : null,
    protocol_blocks_sync: node.protocol_blocks_sync ?? node.sync_status,
    resource_version: node.resource_version ?? 0,
    configured: node.configured ?? false,
    enabled: node.enabled ?? true,
    allow_new_work: node.allow_new_work ?? node.enabled ?? true,
    roles: node.roles ?? [],
    failure_domain: node.failure_domain ?? "",
    capacity: node.capacity ?? { max_forwards: 0 },
    schema_compatible: node.schema_compatible ?? false,
    cleanup_capable: node.cleanup_capable ?? false,
    capabilities: node.capabilities ?? [],
    supported_schema_versions: node.supported_schema_versions ?? [],
    allowed_actions: node.allowed_actions,
    blocked_reasons: node.blocked_reasons,
  };
}

/** 节点列表使用服务端分页；其他表单不传参数时取得常用完整列表。 */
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

/**
 * 为线路与节点连接表单读取完整的节点选项。
 * 这些选择器不能只依赖节点列表当前页，否则翻页后的节点会凭空消失。
 */
export async function listAllNodes(): Promise<L4WayNode[]> {
  const items: L4WayNode[] = [];
  let page = 1;

  while (true) {
    const result = await listNodes({ page, page_size: 200 });
    items.push(...result.items);
    if (items.length >= result.total || result.items.length === 0) return items;
    page += 1;
  }
}

export async function createInstallCommand(input: InstallCommandRequest): Promise<InstallCommand> {
  if (apiConfig.USE_MOCK) {
    return request<InstallCommand>("/nodes/install-command", { method: "POST", body: input });
  }
  const raw = await request<{
    node_id: string;
    token_id?: string;
    install_command: string;
    bundle_base64: string;
    expires_at: string;
    prerequisite?: string;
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
    prerequisite: raw.prerequisite,
  };
}

export function deletePendingNode(nodeId: string) {
  return request<void>(`/nodes/${encodeURIComponent(nodeId)}`, { method: "DELETE" });
}

export function updateNodeProtocolBlocks(nodeId: string, input: NodeProtocolBlocksUpdate) {
  return request<NodeProtocolBlocksResult>(`/nodes/${encodeURIComponent(nodeId)}/protocol-blocks`, {
    method: "PATCH",
    body: input,
  });
}

export function updateNodeConfiguration(nodeId: string, input: NodeConfigurationUpdate) {
  return request<NodeConfigurationResult>(`/nodes/${encodeURIComponent(nodeId)}/configuration`, {
    method: "PATCH",
    body: input,
  });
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

import { apiConfig, makeIdempotencyKey, request } from "./client";
import type {
  CleanupOperation,
  Forward,
  ForwardCreateInput,
  ForwardDeleteMode,
  ForwardDeleteResult,
  ForwardListQuery,
  ForwardMutationResult,
  ForwardTCPCheck,
  ForwardUpdateInput,
  Paginated,
  ResourceState,
} from "./types";

interface RawRateLimit {
  ingress_bits_per_second: number;
  egress_bits_per_second: number;
  burst_bytes: number;
}

interface RawTrafficQuota {
  bytes: number;
  policy: "pause";
}

type RawForward = Omit<Forward, "status" | "enabled" | "rate_limit" | "traffic_quota_bytes" | keyof ResourceState> &
  Partial<ResourceState> & {
    rate_limit?: RawRateLimit | number | null;
    traffic_quota?: RawTrafficQuota;
    traffic_quota_bytes?: number | null;
  };

function qs(query: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== "") params.set(key, String(value));
  }
  const encoded = params.toString();
  return encoded ? `?${encoded}` : "";
}

function rateLimit(value: number | null | undefined): RawRateLimit | undefined {
  if (value == null) return undefined;
  return {
    ingress_bits_per_second: value,
    egress_bits_per_second: value,
    burst_bytes: Math.max(64 * 1024, Math.ceil(value / 80)),
  };
}

function quota(value: number | null | undefined): RawTrafficQuota | undefined {
  return value == null ? undefined : { bytes: value, policy: "pause" };
}

function requireState(raw: Partial<ResourceState>, resource: string): ResourceState {
  if (
    typeof raw.desired_status !== "string" ||
    typeof raw.sync_status !== "string" ||
    typeof raw.node_status !== "string" ||
    typeof raw.reachability !== "string" ||
    typeof raw.operation_status !== "string" ||
    !Array.isArray(raw.allowed_actions) ||
    !Array.isArray(raw.blocked_reasons)
  ) {
    throw new Error(`Controller returned ${resource} without the v1.2 resource state`);
  }
  return {
    desired_status: raw.desired_status,
    sync_status: raw.sync_status,
    node_status: raw.node_status,
    reachability: raw.reachability,
    operation_status: raw.operation_status,
    allowed_actions: raw.allowed_actions,
    blocked_reasons: raw.blocked_reasons,
  };
}

function toForward(raw: RawForward | Forward): Forward {
  if (!raw.line_id || !raw.line_name || !raw.access_endpoint) {
    throw new Error("Controller returned a forward without its line or access_endpoint");
  }
  const rawRate = raw.rate_limit;
  const rate = typeof rawRate === "number"
    ? rawRate
    : rawRate
      ? Math.max(rawRate.ingress_bits_per_second, rawRate.egress_bits_per_second)
      : null;
  const rawQuota = "traffic_quota" in raw ? raw.traffic_quota : undefined;
  const trafficQuota = rawQuota?.bytes ?? raw.traffic_quota_bytes ?? null;
  const state = requireState(raw, `forward ${raw.id}`);
  return {
    ...raw,
    ...state,
    tenant_name: raw.tenant_name ?? (raw.tenant_id === "owner" ? "管理员" : raw.tenant_id),
    lifecycle: raw.lifecycle,
    status: raw.lifecycle,
    enabled: raw.lifecycle === "active",
    rate_limit: rate,
    traffic_quota_bytes: trafficQuota,
    expires_at: raw.expires_at ?? null,
    port_editable: raw.port_editable ?? false,
    created_at: raw.created_at ?? "",
    updated_at: raw.updated_at ?? "",
  };
}

function createBody(input: ForwardCreateInput) {
  return {
    tenant_id: input.tenant_id,
    protocols: input.protocols,
    listen: input.listen,
    target: input.target,
    line_id: input.line_id,
    auto_port: input.auto_port,
    ...(input.rate_limit !== undefined ? { rate_limit: rateLimit(input.rate_limit) } : {}),
    ...(input.traffic_quota_bytes !== undefined ? { traffic_quota: quota(input.traffic_quota_bytes) } : {}),
    ...(input.expires_at !== undefined ? { expires_at: input.expires_at } : {}),
    ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
  };
}

function mutationForward(result: ForwardMutationResult | Forward): Forward {
  return toForward("forward" in result ? result.forward : result);
}

export async function listForwards(query: ForwardListQuery): Promise<Paginated<Forward>> {
  if (apiConfig.USE_MOCK) {
    const result = await request<Paginated<RawForward | Forward>>(`/forwards${qs({ ...query })}`);
    return { ...result, items: result.items.map(toForward) };
  }

  const raw = await request<{ items: RawForward[] }>("/forwards");
  const search = query.search?.trim().toLowerCase() ?? "";
  const filtered = raw.items.map(toForward).filter((item) => {
    if (query.status && item.lifecycle !== query.status) return false;
    if (query.protocol && !item.protocols.includes(query.protocol)) return false;
    if (!search) return true;
    return [
      item.id,
      item.tenant_name,
      item.line_name,
      item.access_endpoint.address,
      String(item.access_endpoint.port),
      item.target.address,
      String(item.target.port),
    ].some((value) => value.toLowerCase().includes(search));
  });
  const page = Math.max(1, query.page ?? 1);
  const pageSize = Math.max(1, query.page_size ?? 20);
  const start = (page - 1) * pageSize;
  return { items: filtered.slice(start, start + pageSize), total: filtered.length, page, page_size: pageSize };
}

export async function getForward(id: string): Promise<Forward> {
  return toForward(await request<RawForward>(`/forwards/${encodeURIComponent(id)}`));
}

export async function createForward(input: ForwardCreateInput, idempotencyKey = makeIdempotencyKey()): Promise<Forward> {
  const result = await request<ForwardMutationResult | Forward>("/forwards", {
    method: "POST",
    body: apiConfig.USE_MOCK ? input : createBody(input),
    idempotencyKey,
  });
  return mutationForward(result);
}

export async function updateForward(id: string, input: ForwardUpdateInput): Promise<Forward> {
  const body = apiConfig.USE_MOCK
    ? input
    : {
        protocols: input.protocols,
        listen: input.listen,
        target: input.target,
        expires_at: input.expires_at,
        enabled: input.enabled,
        resource_version: input.resource_version,
        ...(input.rate_limit !== undefined ? { rate_limit: rateLimit(input.rate_limit) } : {}),
        ...(input.traffic_quota_bytes !== undefined ? { traffic_quota: quota(input.traffic_quota_bytes) } : {}),
      };
  const result = await request<ForwardMutationResult | Forward>(`/forwards/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body,
  });
  return mutationForward(result);
}

export function setForwardEnabled(id: string, enabled: boolean, resourceVersion: number): Promise<Forward> {
  return request<ForwardMutationResult | Forward>(`/forwards/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: { enabled, resource_version: resourceVersion },
  }).then(mutationForward);
}

export interface DeleteForwardParams {
  id: string;
  mode: ForwardDeleteMode;
  resourceVersion: number;
  drainSeconds?: number;
}

export async function deleteForward({ id, mode, resourceVersion, drainSeconds }: DeleteForwardParams): Promise<ForwardDeleteResult> {
  const query = qs({
    mode,
    resource_version: resourceVersion,
    drain_seconds: mode === "drain" ? drainSeconds : undefined,
  });
  const result = await request<ForwardDeleteResult | Forward>(`/forwards/${encodeURIComponent(id)}${query}`, {
    method: "DELETE",
  });
  if ("id" in result) return { forward: toForward(result) };
  return {
    ...result,
    forward: result.forward ? toForward(result.forward) : undefined,
    cleanup_task: result.cleanup_task as CleanupOperation | undefined,
  };
}

export function checkForwardTCP(id: string) {
  return request<ForwardTCPCheck>(`/forwards/${encodeURIComponent(id)}/tcp-check`, { method: "POST" });
}

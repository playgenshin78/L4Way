import { apiConfig, makeIdempotencyKey, request } from "./client";
import type {
  Paginated,
  Tenant,
  TenantCreateInput,
  TenantPasswordResetInput,
  TenantPolicyResponse,
  TenantPolicyUpdate,
  TenantUpdateInput,
} from "./types";

interface RawTenant {
  id: string;
  name?: string;
  username?: string;
  display_name?: string;
  status: Tenant["status"];
  forwards_count?: number;
  lines_count?: number;
  quota_summary?: Tenant["quota_summary"];
  last_login_at?: string | null;
  active_sessions?: Tenant["active_sessions"];
  expires_at?: string;
  created_at: string;
  resource_version: number;
}

interface RawPolicy {
  tenant_id: string;
  resource_version: number;
  allowed_protocols: TenantPolicyResponse["policy"]["allowed_protocols"] | null;
  max_forwards: number | null;
  ingress_rate_limit_bps: number | null;
  egress_rate_limit_bps: number | null;
  traffic_quota_bytes: number | null;
  traffic_quota_mode?: TenantPolicyResponse["policy"]["traffic_quota_mode"] | null;
  allow_private_targets?: boolean | null;
  denied_target_cidrs: string[] | null;
}

function quotaMode(raw: RawPolicy): TenantPolicyResponse["policy"]["traffic_quota_mode"] {
  if (raw.traffic_quota_mode === "unlimited" || raw.traffic_quota_mode === "lifetime" || raw.traffic_quota_mode === "monthly") {
    return raw.traffic_quota_mode;
  }
  return raw.traffic_quota_bytes ? "lifetime" : "unlimited";
}

function toTenant(raw: RawTenant): Tenant {
  return {
    id: raw.id,
    username: raw.username ?? raw.id,
    display_name: raw.display_name ?? raw.name ?? raw.id,
    status: raw.status,
    forwards_count: raw.forwards_count ?? 0,
    lines_count: raw.lines_count ?? 0,
    quota_summary: raw.quota_summary,
    last_login_at: raw.last_login_at ?? null,
    active_sessions: raw.active_sessions ?? [],
    expires_at: raw.expires_at ?? null,
    created_at: raw.created_at,
    resource_version: raw.resource_version,
  };
}

function toPolicy(raw: RawPolicy): TenantPolicyResponse {
  return {
    tenant_id: raw.tenant_id,
    resource_version: raw.resource_version,
    policy: {
      allowed_protocols: raw.allowed_protocols ?? [],
      max_forwards: raw.max_forwards ?? 0,
      ingress_rate_limit_bps: raw.ingress_rate_limit_bps || null,
      egress_rate_limit_bps: raw.egress_rate_limit_bps || null,
      traffic_quota_bytes: raw.traffic_quota_bytes || null,
      traffic_quota_mode: quotaMode(raw),
      allow_private_targets: raw.allow_private_targets ?? false,
      denied_target_cidrs: raw.denied_target_cidrs ?? [],
    },
  };
}

function fromPolicy(resourceVersion: number, policy: TenantPolicyResponse["policy"]) {
  return {
    resource_version: resourceVersion,
    ...policy,
    ingress_rate_limit_bps: policy.ingress_rate_limit_bps ?? 0,
    egress_rate_limit_bps: policy.egress_rate_limit_bps ?? 0,
    traffic_quota_bytes: policy.traffic_quota_bytes ?? 0,
    traffic_quota_mode: policy.traffic_quota_mode,
  };
}

export interface TenantListQuery {
  page?: number;
  page_size?: number;
}

export async function listTenants(query: TenantListQuery = {}): Promise<Paginated<Tenant>> {
  const page = Math.max(1, Math.floor(query.page ?? 1));
  const pageSize = Math.min(200, Math.max(1, Math.floor(query.page_size ?? 20)));
  if (apiConfig.USE_MOCK) {
    return request<Paginated<Tenant>>(`/tenants?page=${page}&page_size=${pageSize}`);
  }
  const offset = (page - 1) * pageSize;
  const raw = await request<{ items: RawTenant[]; total?: number }>(`/tenants?limit=${pageSize}&offset=${offset}`);
  const items = raw.items.map(toTenant);
  return { items, total: raw.total ?? offset + items.length, page, page_size: pageSize };
}

export async function listAllTenants(): Promise<Tenant[]> {
  const first = await listTenants({ page: 1, page_size: 200 });
  const pageCount = Math.ceil(first.total / first.page_size);
  if (pageCount <= 1) return first.items;
  const remaining = await Promise.all(
    Array.from({ length: pageCount - 1 }, (_, index) => listTenants({ page: index + 2, page_size: first.page_size })),
  );
  return [first, ...remaining].flatMap((page) => page.items);
}

export async function getTenant(id: string) {
  return toTenant(await request<RawTenant>(`/tenants/${id}`));
}

export async function createTenant(input: TenantCreateInput, idempotencyKey = makeIdempotencyKey()) {
  if (apiConfig.USE_MOCK) {
    return request<Tenant>("/tenants", { method: "POST", body: input, idempotencyKey });
  }
  const raw = await request<{ tenant: RawTenant }>("/tenants", {
    method: "POST",
    body: { ...input, name: input.display_name },
    idempotencyKey,
  });
  return toTenant(raw.tenant);
}

export async function updateTenant(id: string, input: TenantUpdateInput) {
  return toTenant(await request<RawTenant>(`/tenants/${id}`, { method: "PATCH", body: input }));
}

export async function resetTenantPassword(id: string, input: TenantPasswordResetInput) {
  return request<void>(`/tenants/${id}/password-reset`, { method: "POST", body: input });
}

export async function getTenantPolicy(id: string) {
  if (apiConfig.USE_MOCK) return request<TenantPolicyResponse>(`/tenants/${id}/policy`);
  return toPolicy(await request<RawPolicy>(`/tenants/${id}/policy`));
}

export async function updateTenantPolicy(id: string, input: TenantPolicyUpdate) {
  if (apiConfig.USE_MOCK) {
    return request<TenantPolicyResponse>(`/tenants/${id}/policy`, { method: "PATCH", body: input });
  }
  const current = await getTenantPolicy(id);
  const merged = { ...current.policy, ...input.policy };
  const raw = await request<RawPolicy>(`/tenants/${id}/policy`, {
    method: "PATCH",
    body: fromPolicy(input.resource_version, merged),
  });
  return toPolicy(raw);
}

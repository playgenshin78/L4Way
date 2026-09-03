import type {
  Account,
  AuditEvent,
  AuditListQuery,
  BackupResult,
  Forward,
  ForwardCreateInput,
  ForwardListQuery,
  ForwardUpdateInput,
  InstallCommand,
  InstallCommandRequest,
  LoginRequest,
  ChangePasswordRequest,
  FabricConnection,
  FabricConnectionCreateInput,
  NodeConfigurationUpdate,
  NodeStatus,
  Paginated,
  SessionPayload,
  SystemSettings,
  SystemSettingsInput,
  SystemStatus,
  Tenant,
  TenantCreateInput,
  TenantPolicyResponse,
  TenantPolicyUpdate,
  TenantUpdateInput,
  Line,
  LineInput,
  UsageSummary,
  CleanupOperation,
  OperationsResponse,
  PlatformSummary,
} from "../types";
import {
  accounts,
  auditEvents,
  createSession,
  destroySession,
  forwards,
  fabricConnections,
  getSession,
  idempotencyCache,
  issueInstallCommand,
  loginAttempts,
  lines,
  nodes,
  tenantPolicies,
  tenants,
  cleanupOperations,
  cleanupOperationTenants,
  rolloutOperations,
  mockResourceState,
} from "./db";

/**
 * 自写 Mock adapter：以 fetch 签名实现，严格遵守真实 Controller API 契约。
 * - 成功响应 {"data": ...}，错误响应 {"error": {code, message}}
 * - CSRF 从 login / /auth/me 响应下发，写操作校验 X-CSRF-Token
 * - 不包含任何虚构端点；生产构建默认不启用（见 client.ts）
 */

const IS_TEST = import.meta.env.MODE === "test";
const MIN_LATENCY = IS_TEST ? 0 : 120;
const MAX_LATENCY = IS_TEST ? 0 : 400;
let latestMockBackup: BackupResult | null = null;

function latency() {
  const ms = MIN_LATENCY + Math.random() * (MAX_LATENCY - MIN_LATENCY);
  return new Promise((r) => setTimeout(r, ms));
}

function ok(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ data }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function err(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

type Ctx = {
  method: string;
  params: URLSearchParams;
  headers: Headers;
  body: unknown;
  account: Account;
};

type Handler = (ctx: Ctx, match: RegExpMatchArray) => Response;

interface Route {
  method: string;
  pattern: RegExp;
  auth: "public" | "session" | "owner";
  handler: Handler;
}

const routes: Route[] = [];

function route(method: string, pattern: string, auth: Route["auth"], handler: Handler) {
  const regex = new RegExp(`^${pattern.replace(/:(\w+)/g, "(?<$1>[^/]+)")}$`);
  routes.push({ method, pattern: regex, auth, handler });
}

function paginate<T>(items: T[], params: URLSearchParams): Paginated<T> {
  const page = Math.max(1, Number(params.get("page") ?? 1) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(params.get("page_size") ?? 10)) || 10);
  const start = (page - 1) * pageSize;
  return { items: items.slice(start, start + pageSize), total: items.length, page, page_size: pageSize };
}

function publicAccount(a: (typeof accounts)[number]): Account {
  const { password: _pw, ...rest } = a;
  return rest;
}

function addAudit(e: Omit<AuditEvent, "id" | "created_at" | "resource_name">) {
  auditEvents.unshift({
    id: `ae-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
    created_at: new Date().toISOString(),
    resource_name: e.resource_id || e.resource_type,
    ...e,
  });
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    const v = Number(p);
    if (!Number.isInteger(v) || v < 0 || v > 255) return null;
    n = (n << 8) | v;
  }
  return n >>> 0;
}

function ipInCidr(ip: string, cidr: string): boolean {
  const [base, bitsRaw] = cidr.split("/");
  const bits = Number(bitsRaw);
  const ipN = ipv4ToInt(ip);
  const baseN = ipv4ToInt(base ?? "");
  if (ipN === null || baseN === null || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  if (bits === 0) return true;
  const mask = (0xffffffff << (32 - bits)) >>> 0;
  return (ipN & mask) === (baseN & mask);
}

function mockResolvedTarget(value: string): string {
  if (ipv4ToInt(value) !== null) return value;
  return "192.0.2.1";
}

const protectedTargetCidrs = ["0.0.0.0/8", "127.0.0.0/8", "169.254.0.0/16", "224.0.0.0/4", "240.0.0.0/4"];

/** 数据面变更：提升入口节点 desired generation，模拟 Agent 异步应用 */
function bumpGeneration(nodeId: string): number {
  const node = nodes.find((n) => n.id === nodeId);
  if (!node) return 0;
  node.desired_generation += 1;
  node.sync_status = "syncing";
  node.operation_status = "syncing";
  const target = node.desired_generation;
  if (IS_TEST) {
    node.applied_generation = target;
    node.sync_status = "in_sync";
    node.operation_status = "ready";
  } else {
    setTimeout(() => {
      node.applied_generation = target;
      node.sync_status = "in_sync";
      node.operation_status = "ready";
    }, 900);
  }
  return target;
}

/* --------------------------------- 认证 --------------------------------- */

route("POST", "/auth/login", "public", ({ body }) => {
  const { username, password } = (body ?? {}) as LoginRequest;
  const key = String(username ?? "").toLowerCase();

  const attempts = (loginAttempts.get(key) ?? []).filter((t) => Date.now() - t < 10 * 60_000);
  if (attempts.length >= 5) {
    loginAttempts.set(key, attempts);
    return err(429, "rate_limited", "尝试次数过多，请 10 分钟后再试");
  }

  const account = accounts.find((a) => a.username.toLowerCase() === key);
  if (!account || account.password !== password) {
    attempts.push(Date.now());
    loginAttempts.set(key, attempts);
    return err(401, "invalid_credentials", "用户名或密码错误");
  }

  loginAttempts.delete(key);
  const session = createSession(account.id);
  addAudit({
    actor: account.username,
    actor_role: account.role,
    action: "auth.login",
    resource_type: "session",
    resource_id: account.id,
    result: "success",
    source_ip: "127.0.0.1",
    detail: {},
  });
  const payload: SessionPayload = { account: publicAccount(account), csrf_token: session.csrf };
  return ok(payload);
});

route("POST", "/auth/logout", "session", ({ account }) => {
  addAudit({
    actor: account.username,
    actor_role: account.role,
    action: "auth.logout",
    resource_type: "session",
    resource_id: account.id,
    result: "success",
    source_ip: "127.0.0.1",
    detail: {},
  });
  destroySession();
  return ok({ ok: true });
});

route("GET", "/auth/me", "session", ({ account }) => {
  const session = getSession()!;
  const payload: SessionPayload = { account, csrf_token: session.csrf };
  return ok(payload);
});

route("POST", "/auth/password", "session", ({ account, body }) => {
  const input = (body ?? {}) as ChangePasswordRequest;
  const stored = accounts.find((item) => item.id === account.id);
  if (!stored || stored.password !== input.current_password) return err(401, "invalid_credentials", "当前密码错误");
  if (!input.new_password || input.new_password.length < 12) return err(400, "invalid_password", "新密码至少需要 12 位");
  stored.password = input.new_password;
  addAudit({
    actor: account.username,
    actor_role: account.role,
    action: "auth.password.change",
    resource_type: "account",
    resource_id: account.id,
    result: "success",
    source_ip: "127.0.0.1",
    detail: {},
  });
  destroySession();
  return new Response(null, { status: 204 });
});

/* --------------------------------- 租户 --------------------------------- */

route("GET", "/tenants", "owner", ({ params }) => ok(paginate([...tenants], params)));

route("POST", "/tenants", "owner", ({ account, body, headers }) => {
  const idem = headers.get("Idempotency-Key");
  if (idem && idempotencyCache.has(idem)) {
    const cached = idempotencyCache.get(idem)!;
    return ok(cached.body, cached.status);
  }
  const input = (body ?? {}) as TenantCreateInput;
  if (!input.username || !/^[a-z0-9_]{3,24}$/.test(input.username))
    return err(400, "validation_error", "用户名需为 3-24 位小写字母、数字或下划线");
  if (accounts.some((a) => a.username === input.username) || tenants.some((t) => t.username === input.username))
    return err(409, "name_conflict", "用户名已存在");
  if (!input.password || input.password.length < 12) return err(400, "validation_error", "初始密码至少 12 位");
  const tenant: Tenant = {
    id: `t-${input.username}`,
    username: input.username,
    display_name: input.display_name || input.username,
    status: "active",
    forwards_count: 0,
    expires_at: null,
    created_at: new Date().toISOString(),
    resource_version: 1,
  };
  tenants.push(tenant);
  tenantPolicies[tenant.id] = {
    ...input.policy,
    traffic_quota_bytes: input.policy.traffic_quota_mode === "unlimited" ? null : input.policy.traffic_quota_bytes,
  };
  accounts.push({
    id: `u-${input.username}`,
    username: input.username,
    display_name: tenant.display_name,
    role: "tenant",
    tenant_id: tenant.id,
    password: input.password,
  });
  addAudit({
    actor: account.username,
    actor_role: account.role,
    action: "tenant.create",
    resource_type: "tenant",
    resource_id: tenant.id,
    result: "success",
    source_ip: "127.0.0.1",
    detail: { username: tenant.username },
  });
  if (idem) idempotencyCache.set(idem, { status: 201, body: tenant });
  return ok(tenant, 201);
});

route("GET", "/tenants/:id", "owner", (_ctx, match) => {
  const tenant = tenants.find((t) => t.id === match.groups!.id);
  if (!tenant) return err(404, "not_found", "租户不存在");
  return ok(tenant);
});

route("PATCH", "/tenants/:id", "owner", ({ account, body }, match) => {
  const tenant = tenants.find((t) => t.id === match.groups!.id);
  if (!tenant) return err(404, "not_found", "租户不存在");
  const input = (body ?? {}) as TenantUpdateInput;
  if (input.resource_version !== tenant.resource_version)
    return err(409, "version_conflict", "数据已变化，请刷新后再编辑");
  if (input.status) tenant.status = input.status;
  if (input.expires_at !== undefined) tenant.expires_at = input.expires_at;
  tenant.resource_version += 1;
  addAudit({
    actor: account.username,
    actor_role: account.role,
    action: "tenant.update",
    resource_type: "tenant",
    resource_id: tenant.id,
    result: "success",
    source_ip: "127.0.0.1",
    detail: { status: input.status, expires_at: input.expires_at },
  });
  return ok(tenant);
});

route("POST", "/tenants/:id/password-reset", "owner", ({ account, body }, match) => {
  const tenant = tenants.find((t) => t.id === match.groups!.id);
  if (!tenant) return err(404, "not_found", "租户不存在");
  const password = (body as { password?: string } | null)?.password ?? "";
  if (password.length < 12) return err(400, "invalid_password", "新密码至少需要 12 位");
  const tenantAccount = accounts.find((item) => item.tenant_id === tenant.id && item.role === "tenant");
  if (!tenantAccount) return err(404, "not_found", "租户账号不存在");
  tenantAccount.password = password;
  addAudit({
    actor: account.username,
    actor_role: account.role,
    action: "tenant.password.reset",
    resource_type: "tenant",
    resource_id: tenant.id,
    result: "success",
    source_ip: "127.0.0.1",
    detail: {},
  });
  return new Response(null, { status: 204 });
});

route("GET", "/tenants/:id/policy", "owner", (_ctx, match) => {
  const tenant = tenants.find((t) => t.id === match.groups!.id);
  if (!tenant) return err(404, "not_found", "租户不存在");
  const res: TenantPolicyResponse = {
    tenant_id: tenant.id,
    resource_version: tenant.resource_version,
    policy: tenantPolicies[tenant.id]!,
  };
  return ok(res);
});

route("PATCH", "/tenants/:id/policy", "owner", ({ account, body }, match) => {
  const tenant = tenants.find((t) => t.id === match.groups!.id);
  if (!tenant) return err(404, "not_found", "租户不存在");
  const input = (body ?? {}) as TenantPolicyUpdate;
  if (input.resource_version !== tenant.resource_version)
    return err(409, "version_conflict", "数据已变化，请刷新后再编辑");
  const nextPolicy = { ...tenantPolicies[tenant.id], ...input.policy };
  if (nextPolicy.traffic_quota_mode === "unlimited") nextPolicy.traffic_quota_bytes = null;
  if (nextPolicy.traffic_quota_mode !== "unlimited" && !nextPolicy.traffic_quota_bytes)
    return err(400, "validation_error", "累计或每月额度需要填写流量数值");
  tenantPolicies[tenant.id] = nextPolicy;
  tenant.resource_version += 1;
  addAudit({
    actor: account.username,
    actor_role: account.role,
    action: "tenant.policy.update",
    resource_type: "tenant",
    resource_id: tenant.id,
    result: "success",
    source_ip: "127.0.0.1",
    detail: { changed: Object.keys(input.policy) },
  });
  const res: TenantPolicyResponse = {
    tenant_id: tenant.id,
    resource_version: tenant.resource_version,
    policy: tenantPolicies[tenant.id],
  };
  return ok(res);
});

/* --------------------------------- 节点 --------------------------------- */

route("GET", "/nodes", "session", ({ account, params }) => {
  if (account.role !== "owner") return err(403, "forbidden", "节点由管理员管理");
  return ok(paginate(nodes, params));
});

route("POST", "/nodes/install-command", "owner", ({ account, body }) => {
  const input = (body ?? {}) as InstallCommandRequest;
  if (!input.node_id || !/^[a-z0-9][a-z0-9-]{1,30}$/.test(input.node_id))
    return err(400, "validation_error", "node_id 需为 2-31 位小写字母、数字或短横线");
  const ttl = input.token_ttl_seconds ?? 900;
  if (!Number.isInteger(ttl) || ttl < 60 || ttl > 86400)
    return err(400, "validation_error", "安装命令有效期需在 60–86400 秒之间");

  let node = nodes.find((n) => n.id === input.node_id);
  if (node?.status === "revoked") return err(409, "invalid_state", "该节点已被吊销，请更换 node_id");
  if (!node) {
    node = {
      ...mockResourceState({ desired_status: "needs_configuration", node_status: "pending", allowed_actions: ["configure", "delete_pending"] }),
      id: input.node_id,
      status: "pending" satisfies NodeStatus,
      agent_version: null,
      desired_generation: 0,
      applied_generation: 0,
      last_seen_at: null,
      labels: [],
      listen_ips: [],
      line_bind_addresses: [],
      observed_addresses: [],
      forwards_count: 0,
      lines_count: 0,
      protocol_blocks: { http: false, https: false, socks: false, tls: false },
      applied_protocol_blocks: null,
      protocol_blocks_sync: "in_sync",
      created_at: new Date().toISOString(),
      resource_version: 0,
      configured: false,
      enabled: true,
      allow_new_work: true,
      roles: [],
      failure_domain: "",
      capacity: { max_forwards: 0 },
      schema_compatible: false,
      cleanup_capable: false,
      capabilities: [],
      supported_schema_versions: [],
    };
    nodes.push(node);
  } else if (node.status === "offline") {
    node.status = "pending";
  }

  const cmd: InstallCommand = issueInstallCommand(node.id, ttl);
  addAudit({
    actor: account.username,
    actor_role: account.role,
    action: "node.install_command",
    resource_type: "node",
    resource_id: node.id,
    result: "success",
    source_ip: "127.0.0.1",
    detail: { token_ttl_seconds: ttl },
  });
  return ok(cmd, 201);
});

route("DELETE", "/nodes/:id", "owner", ({ account }, match) => {
  const index = nodes.findIndex((node) => node.id === match.groups!.id);
  if (index < 0) return err(404, "not_found", "节点不存在");
  const node = nodes[index];
  const canDelete =
    node.status === "pending" &&
    !node.agent_version &&
    node.desired_generation === 0 &&
    node.applied_generation === 0;
  if (!canDelete) return err(409, "node_delete_conflict", "仅能删除尚未注册的待处理节点");
  nodes.splice(index, 1);
  addAudit({
    actor: account.username,
    actor_role: account.role,
    action: "node.delete",
    resource_type: "node",
    resource_id: node.id,
    result: "success",
    source_ip: "127.0.0.1",
    detail: { state: "pending" },
  });
  return new Response(null, { status: 204 });
});

route("PATCH", "/nodes/:id/configuration", "owner", ({ account, body }, match) => {
  const node = nodes.find((item) => item.id === match.groups!.id);
  if (!node) return err(404, "not_found", "节点不存在");
  if (node.status === "pending" || node.status === "revoked")
    return err(409, "invalid_state", "节点尚未接入或身份已吊销，不能保存配置");
  const input = (body ?? {}) as Partial<NodeConfigurationUpdate>;
  if (input.resource_version !== node.resource_version)
    return err(409, "version_conflict", "数据已变化，请刷新后再编辑");
  const nextRoles = input.roles ?? (node.roles.length ? node.roles : ["ingress", "exit"]);
  const nextListenIPs = input.listen_ips ?? (node.listen_ips.length ? node.listen_ips : node.observed_addresses.filter((address) => address.default_route).map((address) => address.address));
  const nextCapacity = input.capacity ?? (node.capacity.max_forwards ? node.capacity : { max_forwards: 1000 });
  const nextFailureDomain = input.failure_domain ?? (node.failure_domain || "default");
  if (!Array.isArray(nextRoles) || nextRoles.length === 0 || nextRoles.some((role) => role !== "ingress" && role !== "exit"))
    return err(400, "validation_error", "至少选择一个有效的节点角色");
  if (!Array.isArray(nextListenIPs) || nextListenIPs.some((address) => !/^((25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(25[0-5]|2[0-4]\d|1?\d?\d)$/.test(address)))
    return err(400, "validation_error", "节点接收地址必须是 IPv4 地址");
  if (node.observed_addresses.length && nextListenIPs.some((value) => !node.observed_addresses.some((observed) => observed.address === value) && !node.listen_ips.includes(value)))
    return err(400, "node_bind_address_not_observed", "请选择 Agent 当前观测到的节点接收地址");
  if (nextRoles.includes("ingress") && nextListenIPs.length === 0)
    return err(400, "validation_error", "入口能力至少需要一个节点接收地址");
  if (!Number.isInteger(nextCapacity.max_forwards) || nextCapacity.max_forwards < 1)
    return err(400, "validation_error", "最大转发数需要是大于 0 的整数");
  if (!/^[a-z0-9][a-z0-9._-]{0,119}$/i.test(nextFailureDomain))
    return err(400, "validation_error", "故障域格式无效");
  node.enabled = input.allow_new_work ?? input.enabled ?? node.enabled;
  node.allow_new_work = node.enabled;
  node.roles = [...new Set(nextRoles)];
  node.listen_ips = [...new Set(nextListenIPs)];
  node.labels = input.labels ? Object.entries(input.labels).map(([key, value]) => `${key}=${value}`).sort() : node.labels;
  node.failure_domain = nextFailureDomain === "default" ? "" : nextFailureDomain;
  node.capacity = { ...nextCapacity };
  node.configured = true;
  if (node.status === "needs_configuration") node.status = "online";
  node.desired_status = node.enabled ? "accepting_new_work" : "existing_work_only";
  node.sync_status = node.status === "offline" ? "not_confirmed" : "syncing";
  node.operation_status = "syncing";
  node.resource_version += 1;
  node.desired_generation += 1;
  addAudit({
    actor: account.username,
    actor_role: account.role,
    action: "node.configuration.update",
    resource_type: "node",
    resource_id: node.id,
    result: "success",
    source_ip: "127.0.0.1",
    detail: { roles: node.roles, listen_ips: node.listen_ips },
  });
  return ok({ node_id: node.id, desired_status: "configured", sync_status: node.sync_status, rollout: { scheduled: true, revision: node.resource_version } }, 202);
});

route("PATCH", "/nodes/:id/protocol-blocks", "owner", ({ account, body }, match) => {
  const node = nodes.find((item) => item.id === match.groups!.id);
  if (!node) return err(404, "not_found", "节点不存在");
  if (!node.configured || node.status === "revoked")
    return err(409, "invalid_state", "节点完成配置后才能设置协议拦截");
  const input = (body ?? {}) as { resource_version?: number; protocol_blocks?: Partial<typeof node.protocol_blocks> };
  if (input.resource_version !== node.resource_version)
    return err(409, "version_conflict", "数据已变化，请刷新后再编辑");
  const blocks = input.protocol_blocks;
  if (!blocks || [blocks.http, blocks.https, blocks.socks, blocks.tls].some((value) => typeof value !== "boolean"))
    return err(400, "validation_error", "协议拦截设置不完整");
  if (!node.schema_compatible) return err(409, "agent_upgrade_required", "节点 Agent 版本过旧；请先升级 Agent 再修改协议策略");
  const applied = node.applied_protocol_blocks ?? { http: false, https: false, socks: false, tls: false };
  node.protocol_blocks = { http: blocks.http!, https: blocks.https!, socks: blocks.socks!, tls: blocks.tls! };
  node.protocol_blocks_sync = "syncing";
  node.resource_version += 1;
  node.desired_generation += 1;
  addAudit({
    actor: account.username,
    actor_role: account.role,
    action: "node.protocol_blocks.update",
    resource_type: "node",
    resource_id: node.id,
    result: "success",
    source_ip: "127.0.0.1",
    detail: { protocol_blocks: node.protocol_blocks },
  });
  if (IS_TEST && node.status === "online") {
    node.applied_protocol_blocks = { ...node.protocol_blocks };
    node.protocol_blocks_sync = "in_sync";
  }
  return ok({ desired: node.protocol_blocks, applied, sync_status: node.protocol_blocks_sync, rollout: { scheduled: true, revision: node.resource_version } }, 202);
});

route("POST", "/nodes/:id/upgrade", "owner", ({ account }, match) => {
  const node = nodes.find((item) => item.id === match.groups!.id);
  if (!node) return err(404, "not_found", "节点不存在");
  if (node.status !== "online" && node.status !== "needs_configuration") return err(409, "node_offline", "节点当前离线，无法执行操作");
  node.agent_version = "beta.latest";
  node.last_seen_at = new Date().toISOString();
  addAudit({
    actor: account.username,
    actor_role: account.role,
    action: "node.upgrade",
    resource_type: "node",
    resource_id: node.id,
    result: "success",
    source_ip: "127.0.0.1",
    detail: {},
  });
  return ok({ node_id: node.id, status: "restarting", message: "新版 Agent 已校验并安装，节点正在重启" }, 202);
});

route("POST", "/nodes/:id/revoke", "owner", ({ account }, match) => {
  const node = nodes.find((item) => item.id === match.groups!.id);
  if (!node) return err(404, "not_found", "节点不存在");
  if (node.status === "revoked") return err(409, "node_revoked", "该节点身份已经吊销");
  if (forwards.some((forward) => forward.ingress_node_id === node.id || forward.exit_node_id === node.id))
    return err(409, "node_in_use", "请先迁移或删除这个节点承载的全部转发");
  if (lines.some((line) => line.ingress_node_id === node.id || line.exit_node_id === node.id))
    return err(409, "node_in_use", "请先删除或修改使用此节点的线路");
  node.status = "revoked";
  node.last_seen_at = null;
  addAudit({
    actor: account.username,
    actor_role: account.role,
    action: "node.revoke",
    resource_type: "node",
    resource_id: node.id,
    result: "success",
    source_ip: "127.0.0.1",
    detail: { identity_revoked: true, remote_cleanup: false },
  });
  return new Response(null, { status: 204 });
});

route("POST", "/nodes/:id/uninstall", "owner", ({ account }, match) => {
  const node = nodes.find((item) => item.id === match.groups!.id);
  if (!node) return err(404, "not_found", "节点不存在");
  if (node.status !== "online" && node.status !== "needs_configuration") return err(409, "node_offline", "节点当前离线，无法执行操作");
  if (forwards.some((forward) => forward.ingress_node_id === node.id || forward.exit_node_id === node.id))
    return err(409, "node_in_use", "请先迁移或删除这个节点承载的全部转发");
  if (lines.some((line) => line.ingress_node_id === node.id || line.exit_node_id === node.id))
	return err(409, "node_in_use", "请先删除或修改使用此节点的线路");
  if (node.desired_generation !== node.applied_generation)
    return err(409, "node_not_synced", "节点配置尚未同步完成，暂时不能卸载");
  node.status = "revoked";
  node.last_seen_at = null;
  addAudit({
    actor: account.username,
    actor_role: account.role,
    action: "node.uninstall",
    resource_type: "node",
    resource_id: node.id,
    result: "success",
    source_ip: "127.0.0.1",
    detail: { identity_revoked: true },
  });
  return ok({ node_id: node.id, status: "uninstalled", message: "Agent 已卸载，节点身份已吊销" }, 202);
});

/* ------------------------------- 节点连接 ------------------------------- */

function fabricVersion() {
  return fabricConnections.reduce((latest, connection) => Math.max(latest, connection.resource_version), 1);
}

function connectedNodes(firstNodeID: string, secondNodeID: string) {
  return fabricConnections.some(
    (connection) =>
      (connection.first_node_id === firstNodeID && connection.second_node_id === secondNodeID) ||
      (connection.first_node_id === secondNodeID && connection.second_node_id === firstNodeID),
  );
}

function validFabricEndpoint(value: string) {
  const match = value.match(/^((?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}):(\d{1,5})$/);
  return Boolean(match && Number(match[2]) >= 1 && Number(match[2]) <= 65535);
}

function validFabricCIDR(value: string) {
  const [address, prefix] = value.split("/");
  return prefix === "31" && ipv4ToInt(address ?? "") !== null;
}

function bumpFabricNodes(...nodeIDs: string[]) {
  for (const nodeID of nodeIDs) {
    const node = nodes.find((item) => item.id === nodeID);
    if (!node) continue;
    node.desired_generation += 1;
    node.resource_version += 1;
  }
}

route("GET", "/fabric-links", "owner", () => ok({ items: fabricConnections.map((connection) => ({ ...connection })) }));

route("POST", "/fabric-links", "owner", ({ account, body }) => {
  const input = (body ?? {}) as FabricConnectionCreateInput;
  if (input.resource_version !== fabricVersion()) return err(409, "version_conflict", "数据已变化，请刷新后再编辑");
  if (!input.first_node_id || !input.second_node_id || input.first_node_id === input.second_node_id)
    return err(400, "validation_error", "请选择两台不同的已配置节点");
  const first = nodes.find((item) => item.id === input.first_node_id);
  const second = nodes.find((item) => item.id === input.second_node_id);
  if (!first || !second || !first.configured || !second.configured || first.status !== "online" || second.status !== "online" || !first.enabled || !second.enabled)
    return err(409, "node_not_online", "两个节点都必须在线、已配置且启用");
  if (connectedNodes(first.id, second.id)) return err(409, "fabric_connection_exists", "这两台节点已经建立连接");
  if (!validFabricEndpoint(input.first_endpoint) || !validFabricEndpoint(input.second_endpoint))
    return err(400, "validation_error", "节点对端可达地址格式应为 IPv4:端口");
  if (!validFabricCIDR(input.link_cidr)) return err(400, "validation_error", "连接私网必须是 IPv4 /31，例如 10.250.0.0/31");
  if (!Number.isInteger(input.first_listen_port) || !Number.isInteger(input.second_listen_port) || input.first_listen_port < 1 || input.second_listen_port < 1)
    return err(400, "validation_error", "WireGuard 监听端口必须是 1–65535");
  if ((input.mtu ?? 1420) < 1280 || (input.mtu ?? 1420) > 9000) return err(400, "validation_error", "MTU 必须是 1280–9000");
  const nextVersion = fabricVersion() + 1;
  const connection: FabricConnection = {
    id: `fabric-${Date.now().toString(36)}`,
    first_node_id: first.id,
    second_node_id: second.id,
    transport: "wireguard",
    link_cidr: input.link_cidr,
    mtu: input.mtu ?? 1420,
    persistent_keepalive_seconds: input.persistent_keepalive_seconds ?? 25,
    managed: true,
    resource_version: nextVersion,
  };
  fabricConnections.push(connection);
  bumpFabricNodes(first.id, second.id);
  addAudit({ actor: account.username, actor_role: account.role, action: "fabric.connection.create", resource_type: "fabric_connection", resource_id: connection.id, result: "success", source_ip: "127.0.0.1", detail: { first_node_id: first.id, second_node_id: second.id } });
  return ok(connection, 201);
});

route("DELETE", "/fabric-links/:id", "owner", ({ account, params }, match) => {
  const index = fabricConnections.findIndex((connection) => connection.id === match.groups!.id);
  if (index < 0) return err(404, "not_found", "节点连接不存在");
  const connection = fabricConnections[index];
  if (!connection) return err(404, "not_found", "节点连接不存在");
  if (Number(params.get("resource_version")) !== connection.resource_version)
    return err(409, "version_conflict", "数据已变化，请刷新后再编辑");
  if (lines.some((line) => line.type === "relay" && ((line.ingress_node_id === connection.first_node_id && line.exit_node_id === connection.second_node_id) || (line.ingress_node_id === connection.second_node_id && line.exit_node_id === connection.first_node_id))))
    return err(409, "fabric_connection_in_use", "仍有中转线路使用这条节点连接；请先删除或改为其他路径");
  fabricConnections.splice(index, 1);
  bumpFabricNodes(connection.first_node_id, connection.second_node_id);
  addAudit({ actor: account.username, actor_role: account.role, action: "fabric.connection.delete", resource_type: "fabric_connection", resource_id: connection.id, result: "success", source_ip: "127.0.0.1", detail: { first_node_id: connection.first_node_id, second_node_id: connection.second_node_id } });
  return new Response(null, { status: 204 });
});

/* ---------------------------------- 线路 --------------------------------- */

function viewLine(line: Line, account: Account): Line {
	const active = forwards.filter((forward) => forward.line_id === line.id);
  const cleanup = cleanupOperations.filter((operation) => operation.line_id === line.id && operation.operation_status !== "completed" && operation.operation_status !== "abandoned");
  const occupied = new Set([...active.map((forward) => forward.access_endpoint.port), ...cleanup.map((operation) => operation.access_endpoint.port)]);
  const capacity = (line.port_end ?? 0) - (line.port_start ?? 0) + 1;
  const requiredNode = nodes.find((node) => node.id === line.ingress_node_id);
  const usable = line.allow_new_forwards && requiredNode?.node_status === "online" && capacity > occupied.size;
  const projected: Line = {
    ...line,
    forwards_count: active.length,
    ports_used: occupied.size,
    ports_available: Math.max(0, capacity - occupied.size),
    desired_status: line.allow_new_forwards ? "accepting_new_forwards" : "existing_forwards_only",
    sync_status: line.sync_status,
    node_status: requiredNode?.node_status ?? "unavailable",
    reachability: "not_applicable",
    operation_status: line.operation_status,
    allowed_actions: account.role === "owner"
      ? ["edit", ...(usable ? ["create_forward"] : []), ...(active.length === 0 && cleanup.length === 0 ? ["delete"] : [])]
      : usable ? ["create_forward"] : [],
    blocked_reasons: [
      ...(active.length ? ["line_has_forwards"] : []),
      ...(cleanup.length ? ["line_cleanup_pending"] : []),
      ...(!line.allow_new_forwards ? ["line_not_accepting_new_forwards"] : []),
      ...(requiredNode?.node_status !== "online" ? ["line_node_offline"] : []),
      ...(capacity <= occupied.size ? ["port_pool_exhausted"] : []),
    ],
  };
	if (account.role === "owner") return { ...projected, tenant_ids: [...(projected.tenant_ids ?? [])] };
	const {
		type: _type,
		ingress_node_id: _ingress,
		exit_node_id: _exit,
		listen_address: _listenAddress,
		bind_address: _bindAddress,
		port_start: _portStart,
		port_end: _portEnd,
		tenant_ids: _tenantIDs,
		ports_used: _portsUsed,
		...safe
	} = projected;
	return safe as Line;
}

function validateLineInput(input: LineInput): string | null {
	if (!input.name?.trim()) return "请输入线路名称";
	if (!input.access_host?.trim()) return "请输入客户端访问地址";
	if (input.type !== "direct" && input.type !== "relay") return "请选择线路类型";
	if (!Number.isInteger(input.port_start) || !Number.isInteger(input.port_end) || input.port_start < 1 || input.port_end > 65535 || input.port_start > input.port_end) return "自动端口范围不合法";
	if (!input.ingress_node_id) return "请选择入口节点";
	if (input.type === "relay" && (!input.exit_node_id || input.ingress_node_id === input.exit_node_id)) return "中转线路需要选择不同的出口节点";
	const ingress = nodes.find((node) => node.id === input.ingress_node_id);
	const exit = input.exit_node_id ? nodes.find((node) => node.id === input.exit_node_id) : null;
	if (!ingress || input.type === "relay" && !exit) return "所选节点不存在";
	if (input.type === "relay" && !connectedNodes(input.ingress_node_id, input.exit_node_id ?? "")) return "入口和出口节点尚未建立连接，请先在节点页完成 WireGuard 连接配置";
	if (!input.bind_address || !ingress.observed_addresses.some((address) => address.address === input.bind_address) && !ingress.listen_ips.includes(input.bind_address)) return "节点接收地址不是 Agent 当前观测到的本机地址";
	if (!input.tenant_ids.every((id) => tenants.some((tenant) => tenant.id === id))) return "包含不存在的租户";
	return null;
}

function lineImmutableChanged(line: Line, input: LineInput) {
	return line.type !== input.type || line.ingress_node_id !== input.ingress_node_id || (line.exit_node_id ?? "") !== (input.exit_node_id ?? "") || line.bind_address !== input.bind_address || line.port_start !== input.port_start || line.port_end !== input.port_end;
}

function lineList(account: Account, params: URLSearchParams) {
	const all = account.role === "owner" ? lines : lines.filter((line) => line.allow_new_forwards && line.tenant_ids?.includes(account.tenant_id ?? ""));
	const limit = Math.max(1, Number(params.get("limit")) || 50);
	const offset = Math.max(0, Number(params.get("offset")) || 0);
	return ok({ items: all.slice(offset, offset + limit).map((line) => viewLine(line, account)), total: all.length, limit, offset });
}

function lineGet(account: Account, id: string) {
	const line = lines.find((item) => item.id === id);
	if (!line) return err(404, "not_found", "线路不存在");
	if (account.role !== "owner" && (!line.allow_new_forwards || !line.tenant_ids?.includes(account.tenant_id ?? ""))) return err(404, "not_found", "线路不存在或无权访问");
	return ok(viewLine(line, account));
}

function lineCreate(account: Account, body: unknown) {
	const input = (body ?? {}) as LineInput;
	const validation = validateLineInput(input);
	if (validation) return err(400, "validation_error", validation);
	const now = new Date().toISOString();
	const line: Line = {
    ...mockResourceState({ desired_status: input.allow_new_forwards === false ? "existing_forwards_only" : "accepting_new_forwards", reachability: "not_applicable", allowed_actions: ["edit", "create_forward", "delete"] }),
    id: `line-${Date.now().toString(36)}`, name: input.name.trim(), type: input.type,
    ingress_node_id: input.ingress_node_id, exit_node_id: input.type === "relay" ? input.exit_node_id : undefined,
    listen_address: input.bind_address, bind_address: input.bind_address, access_host: input.access_host.trim(),
    port_start: input.port_start, port_end: input.port_end,
    allow_new_forwards: input.allow_new_forwards !== false, enabled: input.allow_new_forwards !== false,
    tenant_ids: [...new Set(input.tenant_ids)], resource_version: 1, created_at: now, updated_at: now,
    forwards_count: 0, ports_used: 0, ports_available: input.port_end - input.port_start + 1,
  };
	lines.unshift(line);
	addAudit({ actor: account.username, actor_role: account.role, action: "line.create", resource_type: "line", resource_id: line.id, result: "success", source_ip: "127.0.0.1", detail: {} });
	return ok(viewLine(line, account), 201);
}

function lineUpdate(account: Account, id: string, body: unknown) {
	const line = lines.find((item) => item.id === id);
	if (!line) return err(404, "not_found", "线路不存在");
	const input = (body ?? {}) as LineInput;
	if (input.resource_version !== line.resource_version) return err(409, "version_conflict", "数据已变化，请刷新后再编辑");
	const validation = validateLineInput(input);
	if (validation) return err(400, "validation_error", validation);
	if (line.type !== input.type) return err(400, "validation_error", "线路类型创建后不能修改；如需更换类型，请新建一条线路");
	const used = forwards.some((forward) => forward.line_id === line.id);
	if (used && lineImmutableChanged(line, input)) return err(409, "line_in_use", "这条线路已有转发在使用；不能修改类型、节点、入口 IP 或端口范围");
	const removed = (line.tenant_ids ?? []).filter((tenantID) => !input.tenant_ids.includes(tenantID));
	for (const forward of forwards) {
		if (forward.line_id === line.id && removed.includes(forward.tenant_id) && forward.status !== "force_deleting") {
			forward.status = "paused";
			forward.lifecycle = "paused";
			forward.enabled = false;
			forward.desired_status = "paused";
			forward.resource_version += 1;
		}
	}
	Object.assign(line, {
    name: input.name.trim(), type: input.type, ingress_node_id: input.ingress_node_id,
    exit_node_id: input.type === "relay" ? input.exit_node_id : undefined,
    listen_address: input.bind_address, bind_address: input.bind_address, access_host: input.access_host.trim(),
    port_start: input.port_start, port_end: input.port_end,
    allow_new_forwards: input.allow_new_forwards !== false, enabled: input.allow_new_forwards !== false,
    desired_status: input.allow_new_forwards !== false ? "accepting_new_forwards" : "existing_forwards_only",
    tenant_ids: [...new Set(input.tenant_ids)], updated_at: new Date().toISOString(), resource_version: line.resource_version + 1,
  });
	addAudit({ actor: account.username, actor_role: account.role, action: "line.update", resource_type: "line", resource_id: line.id, result: "success", source_ip: "127.0.0.1", detail: {} });
	return ok(viewLine(line, account));
}

function lineDelete(account: Account, id: string, params: URLSearchParams) {
	const index = lines.findIndex((item) => item.id === id);
	if (index < 0) return err(404, "not_found", "线路不存在");
	const line = lines[index];
	if (Number(params.get("resource_version")) !== line.resource_version) return err(409, "version_conflict", "数据已变化，请刷新后再编辑");
	if (forwards.some((forward) => forward.line_id === line.id)) return err(409, "line_in_use", "请先删除使用这条线路的转发");
	lines.splice(index, 1);
	addAudit({ actor: account.username, actor_role: account.role, action: "line.delete", resource_type: "line", resource_id: line.id, result: "success", source_ip: "127.0.0.1", detail: {} });
	return new Response(null, { status: 204 });
}

for (const base of ["/lines"]) {
	route("GET", base, "session", ({ account, params }) => lineList(account, params));
	route("GET", `${base}/:id`, "session", ({ account }, match) => lineGet(account, match.groups!.id));
	route("POST", base, "owner", ({ account, body }) => lineCreate(account, body));
	route("PATCH", `${base}/:id`, "owner", ({ account, body }, match) => lineUpdate(account, match.groups!.id, body));
	route("DELETE", `${base}/:id`, "owner", ({ account, params }, match) => lineDelete(account, match.groups!.id, params));
}

/* --------------------------------- 转发 --------------------------------- */

function visibleForwards(account: Account): Forward[] {
  const all = account.role === "owner" ? forwards : forwards.filter((f) => f.tenant_id === account.tenant_id);
  return [...all].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}

function viewForward(forward: Forward, account: Account): Forward {
  if (account.role === "owner") return { ...forward };
	// Tenant only receives the client-facing endpoint and product fields.
	const {
    path_mode: _pathMode,
    ingress_node_id: _ingressID,
    ingress_node_name: _ingressName,
    exit_node_id: _exitID,
    exit_node_name: _exitName,
    listen: _listen,
    bind_endpoint: _bindEndpoint,
    plan_revision: _planRevision,
    ...safe
  } = forward;
	return {
		...safe,
	} as Forward;
}

function viewCleanupOperation(operation: CleanupOperation, account: Account): CleanupOperation {
  if (account.role === "owner") return { ...operation, nodes: operation.nodes?.map((node) => ({ ...node })) };
  const { listen_address: _listenAddress, listen_port: _listenPort, nodes: _nodes, ...safe } = operation;
  return { ...safe, allowed_actions: [] };
}

route("GET", "/forwards", "session", ({ account, params }) => {
  if (account.role === "owner" && nodes.length === 0) {
    return err(409, "cluster_plan_not_configured", "节点网络尚未完成初始化");
  }
  const q: ForwardListQuery = {
    search: params.get("search") ?? "",
    status: (params.get("status") ?? "") as ForwardListQuery["status"],
    protocol: (params.get("protocol") ?? "") as ForwardListQuery["protocol"],
    tenant_scope: (params.get("tenant_scope") ?? "") as ForwardListQuery["tenant_scope"],
  };
  let items = visibleForwards(account);
  if (q.search) {
    const s = q.search.toLowerCase();
    items = items.filter((f) =>
      [f.id, f.target.address, f.access_endpoint.address, String(f.access_endpoint.port), f.tenant_name, f.line_name]
        .join(" ")
        .toLowerCase()
        .includes(s),
    );
  }
  if (q.tenant_scope === "owner") items = items.filter((f) => f.tenant_id === "owner");
  if (q.tenant_scope === "tenants") items = items.filter((f) => f.tenant_id !== "owner");
  if (q.status) items = items.filter((f) => f.status === q.status);
  if (q.protocol) items = items.filter((f) => f.protocols.includes(q.protocol as Forward["protocols"][number]));
  return ok(paginate(items.map((forward) => viewForward(forward, account)), params));
});

function findForwardForUser(account: Account, id: string): Forward | null {
  const f = forwards.find((x) => x.id === id);
  if (!f) return null;
  if (account.role !== "owner" && f.tenant_id !== account.tenant_id) return null;
  return f;
}

route("POST", "/forwards/:id/tcp-check", "session", ({ account }, match) => {
  const forward = findForwardForUser(account, match.groups!.id);
  if (!forward) return err(404, "not_found", "转发不存在或无权访问");
  if (!forward.protocols.includes("tcp")) return err(409, "tcp_not_enabled", "这条转发没有启用 TCP，无法执行 TCP 检查");
  const executionNodeId = forward.path_mode === "via_exit" ? forward.exit_node_id : forward.ingress_node_id;
  const node = nodes.find((item) => item.id === executionNodeId);
  if (!node || node.status !== "online") return err(409, "node_offline", "节点当前离线，无法执行操作");
  addAudit({
    actor: account.username,
    actor_role: account.role,
    action: "forward.tcp_check",
    resource_type: "forward",
    resource_id: forward.id,
    result: "success",
    source_ip: "127.0.0.1",
    detail: { reachable: true, latency_ms: 12.4, execution_node_id: executionNodeId },
  });
  const response: Record<string, unknown> = {
    forward_id: forward.id,
    reachable: true,
    latency_ms: 12.4,
    checked_at: new Date().toISOString(),
    message: "",
  };
  if (account.role === "owner") response.execution_node_id = executionNodeId;
  return ok(response);
});

route("GET", "/forwards/:id", "session", ({ account }, match) => {
  const f = findForwardForUser(account, match.groups!.id);
  if (!f) return err(404, "not_found", "转发不存在或无权访问");
  return ok(viewForward(f, account));
});

/** 租户策略只限制协议、目标、配额和数量；线路决定节点与入口。 */
function checkPolicy(account: Account, tenantId: string, input: ForwardCreateInput, currentForwardCount?: number): string | null {
	if (account.role === "owner" && tenantId === "owner") return null;
	const policy = tenantPolicies[tenantId];
	if (!policy) return "当前账号没有关联租户策略";
	const current = currentForwardCount ?? forwards.filter((forward) => forward.tenant_id === tenantId).length;
	if (policy.max_forwards > 0 && current >= policy.max_forwards) return `已达到转发数量上限（${policy.max_forwards} 条），请联系管理员`;
	const badProtocols = input.protocols.filter((protocol) => !policy.allowed_protocols.includes(protocol));
	if (badProtocols.length) return `协议 ${badProtocols.join("/").toUpperCase()} 未在你的许可范围内`;
	const resolvedTarget = mockResolvedTarget(input.target.address);
	if (protectedTargetCidrs.some((cidr) => ipInCidr(resolvedTarget, cidr))) return `目标地址 ${input.target.address} 位于系统保护网段内`;
	if (!policy.allow_private_targets && ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"].some((cidr) => ipInCidr(resolvedTarget, cidr))) {
		return `当前账号未获准访问内网目标 ${input.target.address}`;
	}
	if (policy.denied_target_cidrs.some((cidr) => ipInCidr(resolvedTarget, cidr))) return `目标地址 ${input.target.address} 位于禁止网段内`;
	if (input.rate_limit != null) {
		const caps = [policy.ingress_rate_limit_bps, policy.egress_rate_limit_bps].filter((value): value is number => typeof value === "number" && value > 0);
		const cap = caps.length ? Math.min(...caps) : Infinity;
		if (input.rate_limit > cap) return `限速不能超过你的带宽上限（${Math.round(cap / 1_000_000)} Mbps）`;
	}
	const policyQuota = policy.traffic_quota_bytes ?? 0;
	if (input.traffic_quota_bytes != null && policyQuota > 0 && input.traffic_quota_bytes > policyQuota)
		return "流量配额不能超过你的账号上限";
	const tenant = tenants.find((item) => item.id === tenantId);
	if (input.expires_at && tenant?.expires_at && input.expires_at > tenant.expires_at) return "转发到期时间不能晚于你的账号到期时间";
	return null;
}

function resolveLineForwardInput(tenantId: string, input: ForwardCreateInput): { input: ForwardCreateInput; line: Line | null; error: string | null; errorCode?: string } {
	if (!input.line_id) return { input, line: null, error: "请选择线路" };
	const line = lines.find((item) => item.id === input.line_id);
	if (!line || !line.allow_new_forwards) return { input, line: null, error: "所选线路暂不允许创建新转发，请选择其他线路" };
	if (tenantId !== "owner" && !line.tenant_ids?.includes(tenantId)) return { input, line: null, error: "这条线路未分配给当前租户，请选择其他线路" };
	const listenAddress = line.bind_address;
	const portStart = line.port_start;
	const portEnd = line.port_end;
	if (!listenAddress || portStart === undefined || portEnd === undefined) return { input, line: null, error: "线路配置不完整，请联系管理员检查线路" };
	const requestedPort = input.listen.port;
	let port = requestedPort;
	if (input.auto_port || port === 0) {
		port = 0;
		for (let candidate = portStart; candidate <= portEnd; candidate += 1) {
			if (!forwards.some((forward) => forward.listen?.address === listenAddress && forward.listen.port === candidate && forward.status !== "force_deleting") && !cleanupOperations.some((operation) => operation.line_id === line.id && operation.access_endpoint.port === candidate && !["completed", "abandoned"].includes(operation.operation_status))) { port = candidate; break; }
		}
		if (port === 0) return { input, line: null, error: "线路端口池已耗尽", errorCode: "line_port_pool_exhausted" };
	}
	if (port < portStart || port > portEnd) return { input, line: null, error: "指定端口不在这条线路的自动端口范围内" };
	return { input: { ...input, line_id: line.id, listen: { address: listenAddress, port } }, line, error: null };
}

route("POST", "/forwards", "session", ({ account, body, headers }) => {
  if (nodes.length === 0) return err(409, "cluster_plan_not_configured", "节点网络尚未完成初始化");
  const idem = headers.get("Idempotency-Key");
  if (idem && idempotencyCache.has(idem)) {
    const cached = idempotencyCache.get(idem)!;
    return ok(cached.body, cached.status);
  }
  const requested = (body ?? {}) as ForwardCreateInput;
  if (!Array.isArray(requested.protocols) || requested.protocols.length === 0)
    return err(400, "validation_error", "至少选择一种协议");

  const tenantId = account.role === "owner" ? (requested.tenant_id || "owner") : account.tenant_id;
  const tenant = tenants.find((t) => t.id === tenantId);
  const ownerForward = account.role === "owner" && tenantId === "owner";
  if (!tenant && !ownerForward)
    return err(400, "validation_error", account.role === "owner" ? "请选择归属" : "当前账号没有关联租户");
	if (account.role !== "owner" && (requested.rate_limit != null || requested.traffic_quota_bytes != null || requested.expires_at != null))
		return err(403, "forbidden", "限速、流量配额和到期时间由管理员管理");
	if (account.role !== "owner" && (requested.listen?.port ?? 0) !== 0)
		return err(403, "forbidden_field", "监听端口由系统自动分配");

	const lineResolution = resolveLineForwardInput(tenantId ?? "", requested);
	if (lineResolution.errorCode === "line_port_pool_exhausted") {
		return err(
			409,
			"line_port_pool_exhausted",
			account.role === "owner" ? "该线路端口池已耗尽，请扩大端口范围" : "当前线路没有可用端口，请联系管理员",
		);
	}
	if (lineResolution.error) return err(403, "line_required", lineResolution.error);
	const input = lineResolution.input;

  const policyError = checkPolicy(account, tenantId ?? "", input);
  if (policyError) return err(403, "policy_violation", policyError);

	const line = lineResolution.line!;
	const node = nodes.find((n) => n.id === line.ingress_node_id);
	if (!node) return err(400, "validation_error", "入口节点不存在");
	if (!node.listen_ips.includes(input.listen.address)) return err(400, "validation_error", "该节点接收地址不属于所选节点");
	const exit = line.type === "relay" ? nodes.find((n) => n.id === line.exit_node_id) : null;
	if (line.type === "relay" && !exit) return err(400, "validation_error", "中转线路缺少出口节点，请联系管理员检查线路设置");

  const conflict = forwards.some(
    (f) =>
      f.ingress_node_id === node.id &&
      f.listen?.address === input.listen.address &&
      f.listen.port === input.listen.port &&
      f.status !== "force_deleting",
  );
  if (conflict) return err(409, "listen_conflict", "该入口端口已被占用");

  const nowIso = new Date().toISOString();
  const created: Forward = {
    ...mockResourceState({ desired_status: input.enabled === false ? "paused" : "active", sync_status: IS_TEST ? "in_sync" : "syncing", operation_status: IS_TEST ? "ready" : "syncing", allowed_actions: input.enabled === false ? ["edit", "edit_port", "resume", "delete"] : ["edit", "edit_port", "pause", "delete"] }),
    id: `fw-${Date.now().toString(36)}`,
    tenant_id: tenantId ?? "",
    tenant_name: ownerForward ? "管理员自用" : tenant!.display_name,
		line_id: line.id,
		line_name: line.name,
		path_mode: line.type === "relay" ? "via_exit" : "direct",
		ingress_node_id: line.ingress_node_id!,
		ingress_node_name: line.ingress_node_id!,
		exit_node_id: line.type === "relay" ? line.exit_node_id ?? null : null,
		exit_node_name: line.type === "relay" ? line.exit_node_id ?? null : null,
    protocols: input.protocols,
    listen: input.listen,
    bind_endpoint: input.listen,
    access_endpoint: { address: line.access_host, port: input.listen.port },
    target: input.target,
    lifecycle: input.enabled === false ? "paused" : "active",
    status: input.enabled === false ? "paused" : "active",
    enabled: input.enabled !== false,
    rate_limit: input.rate_limit ?? null,
    traffic_quota_bytes: input.traffic_quota_bytes ?? null,
    expires_at: input.expires_at ?? null,
    editable: true,
    port_editable: true,
    created_at: nowIso,
    updated_at: nowIso,
    resource_version: 1,
  };
  forwards.unshift(created);
  if (tenant) tenant.forwards_count += 1;
  node.forwards_count += 1;
  addAudit({
    actor: account.username,
    actor_role: account.role,
    action: "forward.create",
    resource_type: "forward",
    resource_id: created.id,
    result: "success",
    source_ip: "127.0.0.1",
    detail: { access_endpoint: `${created.access_endpoint.address}:${created.access_endpoint.port}`, protocols: created.protocols },
  });
  bumpGeneration(node.id);
  const response = { forward: viewForward(created, account), rollout: { scheduled: true, revision: created.resource_version } };
  if (idem) idempotencyCache.set(idem, { status: 201, body: response });
  return ok(response, 201);
});

route("PATCH", "/forwards/:id", "session", ({ account, body }, match) => {
  const f = findForwardForUser(account, match.groups!.id);
  if (!f) return err(404, "not_found", "转发不存在或无权访问");
  const input = (body ?? {}) as ForwardUpdateInput;
  if (input.resource_version !== f.resource_version)
    return err(409, "version_conflict", "数据已变化，请刷新后再编辑");
  if (f.status === "draining" || f.status === "force_deleting")
    return err(409, "invalid_state", "转发正在删除中，无法修改");

  const keys = Object.keys(input).filter((key) => key !== "resource_version");
  const tenantEditing = account.role !== "owner";
  if (!f.editable && keys.some((key) => key !== "enabled" && key !== "listen"))
    return err(403, "not_editable", "此转发的目标配置不能在网页中编辑");
  if (tenantEditing && (input.rate_limit !== undefined || input.traffic_quota_bytes !== undefined || input.expires_at !== undefined))
    return err(403, "forbidden", "限速、流量配额和到期时间由管理员管理");

  if (input.listen) {
    if (!f.port_editable || !f.allowed_actions.includes("edit_port")) return err(409, "port_not_editable", "后端当前不允许修改入口端口");
    const bind = f.bind_endpoint ?? f.listen;
    if (!bind) return err(409, "line_unavailable", "转发缺少节点接收地址");
    if (input.listen.address && input.listen.address !== bind.address) return err(400, "line_locked", "节点接收地址由线路管理，转发只能修改入口端口");
    const port = input.listen.port;
    const line = lines.find((item) => item.id === f.line_id);
    if (!line || !Number.isInteger(port) || port < (line.port_start ?? 1) || port > (line.port_end ?? 65535)) return err(400, "invalid_request", "入口端口不在线路端口范围内");
    const occupied = forwards.some((other) => other.id !== f.id && other.line_id === f.line_id && other.access_endpoint.port === port) || cleanupOperations.some((operation) => operation.line_id === f.line_id && operation.access_endpoint.port === port && !["completed", "abandoned"].includes(operation.operation_status));
    if (occupied) return err(409, "listen_conflict", "该入口端口已被占用或仍在后台清理");
    f.listen = { address: bind.address, port };
    f.bind_endpoint = { address: bind.address, port };
    f.access_endpoint = { ...f.access_endpoint, port };
  }

  const merged: ForwardCreateInput = {
    protocols: input.protocols ?? f.protocols,
    listen: f.listen ?? f.bind_endpoint ?? { address: "", port: f.access_endpoint.port },
    target: input.target ?? f.target,
    rate_limit: tenantEditing ? f.rate_limit : input.rate_limit !== undefined ? input.rate_limit : f.rate_limit,
    traffic_quota_bytes: tenantEditing ? f.traffic_quota_bytes : input.traffic_quota_bytes !== undefined ? input.traffic_quota_bytes : f.traffic_quota_bytes,
    expires_at: tenantEditing ? f.expires_at : input.expires_at !== undefined ? input.expires_at : f.expires_at,
    enabled: input.enabled ?? f.enabled,
    line_id: f.line_id,
  };
  if (tenantEditing) {
    const currentCount = Math.max(0, forwards.filter((forward) => forward.tenant_id === f.tenant_id).length - 1);
    const policyError = checkPolicy(account, f.tenant_id, merged, currentCount);
    if (policyError) return err(403, "policy_violation", policyError);
  }
  if (input.protocols !== undefined) f.protocols = input.protocols;
  if (input.target !== undefined) f.target = input.target;
  if (!tenantEditing && input.rate_limit !== undefined) f.rate_limit = input.rate_limit;
  if (!tenantEditing && input.traffic_quota_bytes !== undefined) f.traffic_quota_bytes = input.traffic_quota_bytes;
  if (!tenantEditing && input.expires_at !== undefined) f.expires_at = input.expires_at;
  if (input.enabled !== undefined) {
    f.enabled = input.enabled;
    f.lifecycle = input.enabled ? "active" : "paused";
    f.status = f.lifecycle;
  }

  f.desired_status = f.lifecycle;
  f.sync_status = IS_TEST ? "in_sync" : "syncing";
  f.operation_status = IS_TEST ? "ready" : "syncing";
  f.allowed_actions = f.lifecycle === "active" ? ["edit", "edit_port", "pause", "delete"] : ["edit", "edit_port", "resume", "delete"];
  f.blocked_reasons = [];
  f.updated_at = new Date().toISOString();
  f.resource_version += 1;
  bumpGeneration(f.ingress_node_id!);
  addAudit({
    actor: account.username,
    actor_role: account.role,
    action: "forward.update",
    resource_type: "forward",
    resource_id: f.id,
    result: "success",
    source_ip: "127.0.0.1",
    detail: { changed: keys, enabled: f.enabled },
  });
  return ok({ forward: viewForward(f, account), rollout: { scheduled: true, revision: f.resource_version } });
});

route("DELETE", "/forwards/:id", "session", ({ account, params }, match) => {
  const f = findForwardForUser(account, match.groups!.id);
  const rv = Number(params.get("resource_version"));
  if (!Number.isInteger(rv)) return err(400, "validation_error", "缺少 resource_version");
  if (!f) {
    const existing = cleanupOperations.find((operation) => operation.resource_id === match.groups!.id && operation.resource_version === rv && (account.role === "owner" || cleanupOperationTenants[operation.id] === account.tenant_id));
    if (!existing) return err(404, "not_found", "转发不存在或无权访问");
    return ok({ cleanup_task: viewCleanupOperation(existing, account), idempotent: true }, ["completed", "abandoned"].includes(existing.operation_status) ? 200 : 202);
  }
  if (rv !== f.resource_version) return err(409, "version_conflict", "数据已变化，请刷新后再编辑");

  const mode = params.get("mode") === "force" ? "force" : "drain";
  const drainSeconds = params.get("drain_seconds") !== null ? Number(params.get("drain_seconds")) : 300;
  if (mode === "drain" && (!Number.isInteger(drainSeconds) || drainSeconds < 30 || drainSeconds > 86400))
    return err(400, "validation_error", "drain_seconds 需在 30–86400 秒之间");
  if (f.status === "force_deleting") return err(409, "invalid_state", "转发正在强制删除中");

  if (mode === "drain") {
    if (f.status !== "draining") {
      f.lifecycle = "draining";
      f.status = "draining";
      f.enabled = false;
    }
    f.desired_status = "draining";
    f.sync_status = "syncing";
    f.operation_status = "draining";
    f.allowed_actions = ["force_delete"];
    f.blocked_reasons = ["forward_deleting"];
    f.resource_version += 1;
    f.updated_at = new Date().toISOString();
    bumpGeneration(f.ingress_node_id!);
    addAudit({
      actor: account.username,
      actor_role: account.role,
      action: "forward.delete",
      resource_type: "forward",
      resource_id: f.id,
      result: "success",
      source_ip: "127.0.0.1",
      detail: { mode: "drain", drain_seconds: drainSeconds },
    });
    return ok({ forward: viewForward(f, account), rollout: { scheduled: true, revision: f.resource_version } }, 202);
  }

  // Force delete removes the business resource immediately and leaves a durable cleanup operation.
  const cleanup: CleanupOperation = {
    ...mockResourceState({ desired_status: "deleted", sync_status: "syncing", node_status: f.node_status, reachability: "not_applicable", operation_status: "cleaning", allowed_actions: account.role === "owner" ? ["abandon"] : [] }),
    id: `cleanup-${Date.now().toString(36)}`,
    kind: "forward_cleanup",
    resource_type: "forward",
    resource_id: f.id,
    line_id: f.line_id,
    mode: "force",
    status: "pending",
    access_endpoint: { ...f.access_endpoint },
    listen_address: f.bind_endpoint?.address ?? f.listen?.address,
    listen_port: f.bind_endpoint?.port ?? f.listen?.port,
    protocols: [...f.protocols],
    pending_nodes: 1,
    applied_nodes: 0,
    nodes: [{ node_id: f.ingress_node_id ?? "unknown", status: "pending" }],
    resource_version: f.resource_version,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  cleanupOperations.unshift(cleanup);
  cleanupOperationTenants[cleanup.id] = f.tenant_id;
  const index = forwards.indexOf(f);
  if (index >= 0) forwards.splice(index, 1);
  const tenant = tenants.find((item) => item.id === f.tenant_id);
  if (tenant) tenant.forwards_count = Math.max(0, tenant.forwards_count - 1);
  const node = nodes.find((item) => item.id === f.ingress_node_id);
  if (node) node.forwards_count = Math.max(0, node.forwards_count - 1);
  bumpGeneration(f.ingress_node_id!);
  addAudit({
    actor: account.username,
    actor_role: account.role,
    action: "forward.delete",
    resource_type: "forward",
    resource_id: f.id,
    result: "success",
    source_ip: "127.0.0.1",
    detail: { mode: "force", conntrack_cleanup: true },
  });
  return ok({ cleanup_task: viewCleanupOperation(cleanup, account), rollout: { scheduled: true, revision: f.resource_version } }, 202);
});

/* ------------------------------- 后台操作 ------------------------------- */

route("GET", "/operations", "session", ({ account }) => {
  const cleanup = cleanupOperations
    .filter((operation) => account.role === "owner" || cleanupOperationTenants[operation.id] === account.tenant_id)
    .map((operation) => viewCleanupOperation(operation, account));
  const result: OperationsResponse = {
    items: cleanup,
    cleanup_tasks: cleanup,
    rollouts: account.role === "owner" ? rolloutOperations.map((operation) => ({ ...operation })) : [],
  };
  return ok(result);
});

route("POST", "/operations/:id/abandon", "owner", ({ account, body }, match) => {
  const input = (body ?? {}) as { confirm_residual_rules?: boolean };
  if (!input.confirm_residual_rules) return err(400, "confirmation_required", "必须确认离线节点上可能残留转发规则");
  const operation = cleanupOperations.find((item) => item.id === match.groups!.id);
  if (!operation) return err(404, "not_found", "后台清理任务不存在");
  if (!operation.allowed_actions.includes("abandon")) return err(409, "invalid_state", "该任务当前不能放弃");
  operation.status = "abandoned";
  operation.sync_status = "not_confirmed";
  operation.operation_status = "abandoned";
  operation.allowed_actions = [];
  operation.blocked_reasons = ["residual_rules_may_remain"];
  operation.updated_at = new Date().toISOString();
  operation.completed_at = operation.updated_at;
  addAudit({ actor: account.username, actor_role: account.role, action: "forward.cleanup.abandon", resource_type: "forward", resource_id: operation.resource_id, result: "success", source_ip: "127.0.0.1", detail: { cleanup_task_id: operation.id, residual_rules_may_remain: true } });
  return ok(viewCleanupOperation(operation, account));
});

/* --------------------------------- 审计 --------------------------------- */

route("GET", "/audit", "owner", ({ params }) => {
  const q: AuditListQuery = {
    action: params.get("action") ?? "",
    result: (params.get("result") ?? "") as AuditListQuery["result"],
    actor: params.get("actor") ?? "",
  };
  let items = [...auditEvents].sort((a, b) => b.created_at.localeCompare(a.created_at));
  if (q.action) items = items.filter((e) => e.action.startsWith(q.action!));
  if (q.result) items = items.filter((e) => e.result === q.result);
  if (q.actor) items = items.filter((e) => e.actor.toLowerCase().includes(q.actor!.toLowerCase()));
  return ok(paginate(items, params));
});

route("GET", "/usage", "session", ({ account, params }) => {
  const parsedDays = Number(params.get("days") ?? 30);
  const days = parsedDays === 7 || parsedDays === 90 ? parsedDays : 30;
  const visible = visibleForwards(account);
  const dailyShape = [0.56, 0.78, 0.67, 1.08, 0.94, 1.24, 0.89, 1.13, 0.74, 1.02, 1.34, 0.97, 0.82, 1.15];
  const series = Array.from({ length: days }, (_, index) => {
    const ts = new Date(Date.now() - (days - index - 1) * 86_400_000);
    const bytes = visible.length === 0 ? 0 : Math.round(visible.length * 260_000_000 * dailyShape[index % dailyShape.length]!);
    const upload_bytes = Math.round(bytes * 0.43);
    return { ts: ts.toISOString(), upload_bytes, download_bytes: bytes - upload_bytes, bytes };
  });
  const tenant = account.tenant_id ? tenants.find((item) => item.id === account.tenant_id) : null;
  const policy = account.tenant_id ? tenantPolicies[account.tenant_id] : null;
  const periodBytes = series.reduce((total, point) => total + point.bytes, 0);
  const totalWeight = (visible.length * (visible.length + 1)) / 2;
  let remainingBytes = periodBytes;
  const byForward = visible.map((forward, index) => {
    const bytes = index === visible.length - 1 ? remainingBytes : Math.floor((periodBytes * (index + 1)) / totalWeight);
    remainingBytes -= bytes;
    const upload_bytes = Math.round(bytes * (0.38 + (index % 4) * 0.07));
    return {
      forward,
      result: {
      forward_id: forward.id,
      name: `${forward.access_endpoint.address}:${forward.access_endpoint.port}`,
      protocol: ["tcp", "udp"]
        .filter((protocol) => forward.protocols.includes(protocol as Forward["protocols"][number]))
        .map((protocol) => protocol.toUpperCase())
        .join(" / "),
      upload_bytes,
      download_bytes: bytes - upload_bytes,
      bytes,
      },
    };
  });
  const lineTotals = new Map<string, { line_id: string; name: string; upload_bytes: number; download_bytes: number; bytes: number }>();
  const nodeTotals = new Map<string, { node_id: string; name: string; upload_bytes: number; download_bytes: number; bytes: number }>();
  const tenantTotals = new Map<string, { tenant_id: string; name: string; upload_bytes: number; download_bytes: number; bytes: number }>();
  for (const { forward, result: item } of byForward) {
    const lineID = forward.line_id;
    const existingLine = lineTotals.get(lineID) ?? {
      line_id: lineID,
      name: forward.line_name,
      upload_bytes: 0,
      download_bytes: 0,
      bytes: 0,
    };
    existingLine.upload_bytes += item.upload_bytes;
    existingLine.download_bytes += item.download_bytes;
    existingLine.bytes += item.bytes;
    lineTotals.set(lineID, existingLine);

    const ingressNodeID = forward.ingress_node_id!;
    const existingNode = nodeTotals.get(ingressNodeID) ?? {
      node_id: ingressNodeID,
      name: forward.ingress_node_name ?? "节点已移除",
      upload_bytes: 0,
      download_bytes: 0,
      bytes: 0,
    };
    existingNode.upload_bytes += item.upload_bytes;
    existingNode.download_bytes += item.download_bytes;
    existingNode.bytes += item.bytes;
    nodeTotals.set(ingressNodeID, existingNode);

    if (account.role === "owner") {
      const tenant = tenants.find((item) => item.id === forward.tenant_id);
      const existingTenant = tenantTotals.get(forward.tenant_id) ?? {
        tenant_id: forward.tenant_id,
        name: forward.tenant_id === "owner" ? "管理员自用" : tenant?.display_name ?? forward.tenant_name,
        upload_bytes: 0,
        download_bytes: 0,
        bytes: 0,
      };
      existingTenant.upload_bytes += item.upload_bytes;
      existingTenant.download_bytes += item.download_bytes;
      existingTenant.bytes += item.bytes;
      tenantTotals.set(forward.tenant_id, existingTenant);
    }
  }
  const historyBytes = Math.round(visible.length * 260_000_000 * 240);
  const historyUpload = Math.round(historyBytes * 0.44);
  const monthlyBytes = Math.round(visible.length * 260_000_000 * 19);
  const monthlyUpload = Math.round(monthlyBytes * 0.44);
  const quotaMode = policy?.traffic_quota_mode ?? "unlimited";
  const quotaBytes = quotaMode === "monthly" ? monthlyBytes : historyBytes;
  const quotaUpload = quotaMode === "monthly" ? monthlyUpload : historyUpload;
  const quotaPeriodStart = new Date();
  quotaPeriodStart.setUTCDate(1);
  quotaPeriodStart.setUTCHours(0, 0, 0, 0);
  const quotaPeriodEnd = new Date(quotaPeriodStart);
  quotaPeriodEnd.setUTCMonth(quotaPeriodEnd.getUTCMonth() + 1);
  const result: UsageSummary = {
    scope: account.tenant_id ? "account" : "platform",
    measurement: "L3 bytes including IP headers and retransmissions",
    range_days: days,
    series,
    by_forward: byForward.map(({ result }) => result),
    by_line: [...lineTotals.values()].sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name)),
    by_node: account.role === "owner" ? [...nodeTotals.values()].sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name)) : [],
    by_tenant: account.role === "owner" ? [...tenantTotals.values()].sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name)) : [],
    history: {
      used_bytes: historyBytes,
      upload_bytes: historyUpload,
      download_bytes: historyBytes - historyUpload,
    },
    quota: {
      mode: quotaMode,
      used_bytes: quotaBytes,
      upload_bytes: quotaUpload,
      download_bytes: quotaBytes - quotaUpload,
      quota_bytes: quotaMode === "unlimited" ? null : policy?.traffic_quota_bytes ?? null,
      period_start: quotaMode === "monthly" ? quotaPeriodStart.toISOString() : null,
      period_end: quotaMode === "monthly" ? quotaPeriodEnd.toISOString() : null,
    },
    rate_limit_mbps: policy?.ingress_rate_limit_bps ? policy.ingress_rate_limit_bps / 1_000_000 : null,
    expires_at: tenant?.expires_at ?? null,
  };
  return ok(result);
});

route("GET", "/summary", "session", ({ account }) => {
  const visibleLines = account.role === "owner" ? lines : lines.filter((line) => line.tenant_ids?.includes(account.tenant_id ?? ""));
  const visibleForwardItems = account.role === "owner" ? forwards : forwards.filter((forward) => forward.tenant_id === account.tenant_id);
  const visibleCleanup = cleanupOperations.filter((operation) => account.role === "owner" || cleanupOperationTenants[operation.id] === account.tenant_id);
  const cleanupPending = visibleCleanup.filter((operation) => !["completed", "failed", "abandoned", "upgrade_required"].includes(operation.operation_status)).length;
  const cleanupFailed = visibleCleanup.filter((operation) => ["failed", "upgrade_required"].includes(operation.operation_status)).length;
  const state = mockResourceState({ desired_status: "operational", node_status: account.role === "owner" ? (nodes.some((node) => node.node_status === "offline") ? "mixed" : "online") : "not_applicable", reachability: "unknown", allowed_actions: [] });
  const attention: PlatformSummary["attention"] = [];
  if (cleanupFailed) {
    state.sync_status = "error";
    state.operation_status = "failed";
    state.blocked_reasons.push("cleanup_failed");
    attention.push({ code: "cleanup_failed", count: cleanupFailed });
  } else if (cleanupPending) {
    state.sync_status = "syncing";
    state.operation_status = "cleaning";
    attention.push({ code: "cleanup_pending", count: cleanupPending });
  }
  const usableLine = visibleLines.some((line) => line.allow_new_forwards && line.ports_available > 0);
  if (account.role === "owner") {
    state.allowed_actions.push("add_node", "create_tenant");
    if (nodes.some((node) => node.configured && node.node_status === "online")) state.allowed_actions.push("create_line");
    else state.blocked_reasons.push("eligible_ingress_node_required");
    if (usableLine) state.allowed_actions.push("create_forward");
    else state.blocked_reasons.push(visibleLines.length ? "usable_line_required" : "line_required");
  } else if (usableLine) state.allowed_actions.push("create_forward");
  else state.blocked_reasons.push(visibleLines.length ? "usable_line_required" : "line_required");
  const result: PlatformSummary = {
    role: account.role,
    counts: {
      lines_total: visibleLines.length,
      lines_unhealthy: visibleLines.filter((line) => line.sync_status === "error" || line.node_status === "offline" || line.reachability === "unreachable").length,
      forwards_total: visibleForwardItems.length,
      forwards_running: visibleForwardItems.filter((forward) => forward.lifecycle === "active").length,
      cleanup_pending: cleanupPending,
      cleanup_failed: cleanupFailed,
      ...(account.role === "owner" ? {
        nodes_total: nodes.filter((node) => node.node_status !== "revoked").length,
        nodes_revoked: nodes.filter((node) => node.node_status === "revoked").length,
        nodes_online: nodes.filter((node) => node.node_status === "online").length,
        nodes_needing_configuration: nodes.filter((node) => !node.configured && node.node_status !== "revoked").length,
        nodes_upgrade_required: nodes.filter((node) => node.operation_status === "upgrade_required").length,
        tenants_total: tenants.length,
        tenants_active: tenants.filter((tenant) => tenant.status === "active" && (!tenant.expires_at || Date.parse(tenant.expires_at) > Date.now())).length,
      } : {}),
    },
    attention,
    state,
    ...(account.role === "owner" ? { plan_revision: Math.max(1, ...nodes.map((node) => node.resource_version)) } : {}),
  };
  return ok(result);
});

route("GET", "/system/status", "owner", () => {
  const result: SystemStatus = {
    controller_version: "dev",
    agent_min_version: "dev",
    encryption: "Noise IK / X25519 / AES-256-GCM / SHA-256",
    uptime_seconds: 86_400,
    sqlite: { path: "./state/l4way.db", size_bytes: 2_621_440, wal_enabled: true, healthy: true },
    backup_configured: true,
    last_backup_at: latestMockBackup?.created_at ?? null,
    nodes_online: nodes.filter((node) => node.status === "online").length,
    nodes_total: nodes.length,
    node_install_configured: true,
    signed_release_configured: true,
    nodes_upgrade_required: nodes.filter((node) => node.operation_status === "upgrade_required").length,
    cleanup_tasks_pending: cleanupOperations.filter((operation) => !["completed", "abandoned"].includes(operation.operation_status)).length,
  };
  return ok(result);
});

/* Controller 设置：接入地址、发行公钥、保留期 */
const mockSettings: SystemSettings = {
  node_public_ip: "203.0.113.10",
  node_enroll_port: 8443,
  node_control_port: 9443,
  node_release_signing_public_key: "vhD4NhiiZ8KFoiXlYLwvxKhGlliB70bUPCJ6UFDGX0U",
  audit_retention_days: 365,
  usage_retention_days: 90,
  configured: true,
  pending_nodes: [],
};

route("GET", "/system/settings", "owner", () => ok(mockSettings));

route("PUT", "/system/settings", "owner", ({ body }) => {
  const input = (body ?? {}) as SystemSettingsInput;
  if (input.node_public_ip !== undefined) {
    const value = input.node_public_ip.trim();
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(value) || value.split(".").some((part) => Number(part) > 255)) {
      return err(400, "invalid_request", "节点接入地址必须是 IPv4 字面量，不支持域名");
    }
    if (value !== mockSettings.node_public_ip) {
      // 地址变了：还没确认新地址的节点列出来，和真实后端一样
      mockSettings.pending_nodes = nodes
        .filter((node) => node.node_status !== "revoked")
        .map((node) => ({
          node_id: node.id,
          acknowledged_ip: mockSettings.node_public_ip,
          online: node.node_status === "online",
          never_acknowledged: false,
        }));
    }
    mockSettings.node_public_ip = value;
  }
  for (const key of ["node_enroll_port", "node_control_port"] as const) {
    const value = input[key];
    if (value === undefined) continue;
    if (!Number.isInteger(value) || value < 1 || value > 65535) return err(400, "invalid_request", "端口必须在 1–65535 之间");
    mockSettings[key] = value;
  }
  if (mockSettings.node_enroll_port === mockSettings.node_control_port) {
    return err(400, "invalid_request", "接入端口和控制端口不能相同");
  }
  if (input.node_release_signing_public_key !== undefined) {
    mockSettings.node_release_signing_public_key = input.node_release_signing_public_key.trim();
  }
  for (const key of ["audit_retention_days", "usage_retention_days"] as const) {
    const value = input[key];
    if (value === undefined) continue;
    if (!Number.isInteger(value) || value < 0 || value > 3650) return err(400, "invalid_request", "保留天数必须在 0–3650 之间，0 表示永久保留");
    mockSettings[key] = value;
  }
  mockSettings.configured = Boolean(mockSettings.node_public_ip && mockSettings.node_enroll_port && mockSettings.node_control_port);
  return ok(mockSettings);
});

route("POST", "/system/backup", "owner", () => {
  latestMockBackup = {
    backup_id: `l4way-backup-${Date.now()}`,
    created_at: new Date().toISOString(),
    size_bytes: 2_621_440,
  };
  return ok(latestMockBackup, 201);
});

route("POST", "/system/backup/download", "owner", () => {
  if (!latestMockBackup) return err(404, "backup_not_found", "还没有可下载的备份");
  return new Response(new Blob(["l4way mock backup"], { type: "application/gzip" }), {
    status: 200,
    headers: {
      "Content-Type": "application/gzip",
      "Content-Disposition": `attachment; filename="${latestMockBackup.backup_id}.tar.gz"`,
      "Cache-Control": "no-store",
    },
  });
});

/* -------------------------------- 路由器 -------------------------------- */

export async function mockFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  await latency();

  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://mock.local");
  const path = url.pathname.replace(/^\/api\/v1/, "") || "/";
  const method = (init?.method ?? "GET").toUpperCase();
  const headers = new Headers(init?.headers);

  let body: unknown = undefined;
  if (typeof init?.body === "string" && init.body.length > 0) {
    try {
      body = JSON.parse(init.body);
    } catch {
      return err(400, "bad_json", "请求体不是合法 JSON");
    }
  }

  const matched = routes.find((r) => r.method === method && r.pattern.test(path));
  if (!matched) return err(404, "not_found", `接口不存在：${method} ${path}`);

  const session = getSession();

  if (matched.auth !== "public") {
    if (!session) return err(401, "unauthorized", "会话已失效，请重新登录");
    if (method !== "GET") {
      const token = headers.get("X-CSRF-Token");
      if (!token || token !== session.csrf) return err(403, "csrf_mismatch", "CSRF 校验失败，请刷新页面后重试");
    }
  }

  const stored = session ? (accounts.find((a) => a.id === session.accountId) ?? null) : null;
  if (matched.auth !== "public" && !stored) return err(401, "unauthorized", "会话已失效，请重新登录");
  if (matched.auth === "owner" && stored!.role !== "owner") return err(403, "forbidden", "该操作需要管理员权限");

  const match = path.match(matched.pattern)!;
  return matched.handler(
    { method, params: url.searchParams, headers, body, account: (stored ? publicAccount(stored) : null) as Account },
    match,
  );
}

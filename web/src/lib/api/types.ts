/**
 * L4Way Controller API v1 类型定义。
 * 与真实后端契约严格一致：
 * - 成功响应：{"data": ...}
 * - 错误响应：{"error": {"code": "...", "message": "..."}}
 */

export type Role = "owner" | "tenant";

/* ------------------------------ 权威状态母版 ------------------------------ */

type SyncStatus = "in_sync" | "syncing" | "error" | "not_confirmed" | string;
type OperationStatus =
  | "ready"
  | "syncing"
  | "cleaning"
  | "draining"
  | "completed"
  | "failed"
  | "abandoned"
  | "upgrade_required"
  | "revoked"
  | string;

/**
 * Controller v2.0 的唯一状态模型。界面只能展示这些服务端事实，不能再由
 * generation、心跳或 mutation 的 HTTP 状态自行推导“已同步/已完成”。
 */
export interface ResourceState {
  desired_status: string;
  sync_status: SyncStatus;
  node_status: string;
  reachability: string;
  operation_status: OperationStatus;
  allowed_actions: string[];
  blocked_reasons: string[];
}

export interface Account {
  id: string;
  username: string;
  display_name: string;
  role: Role;
  /** tenant 账号所属租户；owner 为 null */
  tenant_id: string | null;
}

/** 兼容早期页面测试中的命名；运行时仍以 Account 为唯一账号模型。 */
export type User = Account;

export interface LoginRequest {
  username: string;
  password: string;
}

export interface ChangePasswordRequest {
  current_password: string;
  new_password: string;
}

/** login 与 /auth/me 的 data 载荷；csrf_token 仅保存于内存 */
export interface SessionPayload {
  account: Account;
  csrf_token: string;
}

/* ---------------------------------- 转发 ---------------------------------- */

export type Protocol = "tcp" | "udp";
/** 仅管理员内部响应会携带的线路执行方式；租户页面不会使用或展示。 */
type PathMode = "direct" | "via_exit";
export type ForwardStatus = "active" | "paused" | "draining" | "force_deleting";

interface ForwardEndpoint {
  address: string;
  port: number;
}

/** 修改入口端口时地址由线路锁定，前端不重复提交节点接收地址。 */
interface ForwardListenUpdate {
  address?: string;
  port: number;
}

/** 变更响应中的提交回执；长期进度以资源状态母版和 Operations API 为准。 */
interface RolloutReceipt {
  scheduled: boolean;
  revision?: number;
  last_error?: string;
}

export interface Forward extends ResourceState {
  id: string;
  tenant_id: string;
  tenant_name: string;
  /** 所有转发均归属于管理员预设的线路。 */
  line_id: string;
  line_name: string;
  protocols: Protocol[];
  /** Owner-only local listener compatibility field. Never present it to a Tenant. */
  listen?: ForwardEndpoint;
  /** Owner-only Agent binding endpoint. */
  bind_endpoint?: ForwardEndpoint;
  /** The only endpoint a client should connect to or copy. */
  access_endpoint: ForwardEndpoint;
  target: ForwardEndpoint;
  /** 仅管理员响应可用，租户永远不会拿到节点拓扑。 */
  path_mode?: PathMode;
  ingress_node_id?: string;
  ingress_node_name?: string;
  exit_node_id?: string | null;
  exit_node_name?: string | null;
  lifecycle: ForwardStatus;
  /** UI compatibility aliases; never use them to infer sync/completion. */
  status: ForwardStatus;
  enabled: boolean;
  /** 速率上限，单位 bps；null 为不限 */
  rate_limit: number | null;
  traffic_quota_bytes: number | null;
  expires_at: string | null;
  /** Backend field-level affordances. */
  editable: boolean;
  port_editable: boolean;
  plan_revision?: number;
  created_at: string;
  updated_at: string;
  resource_version: number;
}

export interface ForwardCreateInput {
  /** 仅 Owner 可选；Tenant 由后端从会话推断 */
  tenant_id?: string;
  protocols: Protocol[];
  listen: ForwardEndpoint;
  target: ForwardEndpoint;
  /** Owner advanced setting; Tenant requests intentionally omit it. */
  rate_limit?: number | null;
  /** Owner advanced setting; Tenant requests intentionally omit it. */
  traffic_quota_bytes?: number | null;
  /** Owner advanced setting; Tenant requests intentionally omit it. */
  expires_at?: string | null;
  enabled?: boolean;
  /** 选择线路后，访问地址和节点绑定地址均由线路决定。 */
  line_id?: string;
  /** 从线路端口池中原子选取未占用端口。 */
  auto_port?: boolean;
}

export interface ForwardUpdateInput {
  protocols?: Protocol[];
  listen?: ForwardListenUpdate;
  target?: ForwardEndpoint;
  rate_limit?: number | null;
  traffic_quota_bytes?: number | null;
  expires_at?: string | null;
  /** 暂停 / 恢复通过 PATCH enabled 实现 */
  enabled?: boolean;
  resource_version: number;
}

export interface ForwardMutationResult {
  forward: Forward;
  rollout: RolloutReceipt;
}

export type ForwardDeleteMode = "drain" | "force";

/** 管理员视角的二级分栏：自用的 / 租户的。租户视角看不到这个维度。 */
export type ForwardTenantScope = "" | "owner" | "tenants";

/** Controller 的运行期设置。接入地址只收 IPv4 字面量，端口自定义。 */
export interface SystemSettings {
  node_public_ip: string;
  node_enroll_port: number;
  node_control_port: number;
  node_release_signing_public_key: string;
  /** 0 表示永久保留 */
  audit_retention_days: number;
  usage_retention_days: number;
  configured: boolean;
  /** 改了地址之后还停在旧值上的节点。空数组表示全部跟上了。 */
  pending_nodes: PendingContactNode[];
}

export interface PendingContactNode {
  node_id: string;
  /** 这台机器现在实际在用的地址；空表示它还在用安装时那个出厂地址 */
  current_address?: string;
  online: boolean;
}

export interface SystemSettingsInput {
  node_public_ip?: string;
  node_enroll_port?: number;
  node_control_port?: number;
  node_release_signing_public_key?: string;
  audit_retention_days?: number;
  usage_retention_days?: number;
}

export interface ForwardListQuery {
  page?: number;
  page_size?: number;
  search?: string;
  status?: ForwardStatus | "";
  protocol?: Protocol | "";
  tenant_scope?: ForwardTenantScope;
}

export interface ForwardTCPCheck {
  forward_id: string;
  reachable: boolean;
  latency_ms: number;
  checked_at: string;
  /** 仅管理员诊断结果包含；租户不需要知道实际执行节点。 */
  execution_node_id?: string;
  message: string;
}

interface CleanupOperationNode {
  node_id: string;
  target_generation?: number;
  status: string;
  error_code?: string;
  error_message?: string;
  applied_at?: string;
}

export interface CleanupOperation extends ResourceState {
  id: string;
  kind: "forward_cleanup";
  resource_type: "forward";
  resource_id: string;
  line_id: string;
  mode: ForwardDeleteMode;
  status: string;
  access_endpoint: ForwardEndpoint;
  /** Owner-only internal binding facts. */
  listen_address?: string;
  listen_port?: number;
  protocols: Protocol[];
  pending_nodes: number;
  applied_nodes: number;
  nodes?: CleanupOperationNode[];
  last_error?: string;
  resource_version: number;
  created_at: string;
  updated_at: string;
  completed_at?: string;
}

export interface RolloutOperation extends ResourceState {
  id: number;
  kind: "cluster_rollout";
  resource_type: "plan";
  resource_id: string;
  revision: number;
  action: string;
  status: string;
  current_stage: number;
  wave?: string;
  phase?: string;
  pending_nodes: number;
  applied_nodes: number;
  failed_nodes: number;
  failure_message?: string;
  nodes?: Array<{ node_id: string; status: string; error_code?: string; error_message?: string; applied_at?: string }>;
  created_at: string;
  updated_at: string;
  completed_at?: string;
}

export type Operation = CleanupOperation | RolloutOperation;

export interface OperationsResponse {
  items: CleanupOperation[];
  cleanup_tasks: CleanupOperation[];
  rollouts: RolloutOperation[];
}

export interface ForwardDeleteResult {
  cleanup_task?: CleanupOperation;
  forward?: Forward;
  rollout?: RolloutReceipt;
  idempotent?: boolean;
}

/* ---------------------------------- 线路 ---------------------------------- */

/** Owner 创建的可复用转发路径；Tenant 不会收到节点拓扑或其他租户信息。 */
type LineType = "direct" | "relay";

export interface Line extends ResourceState {
  id: string;
  name: string;
  /** 仅管理员收到线路类型与连接配置。 */
  type?: LineType;
  ingress_node_id?: string;
  exit_node_id?: string;
  listen_address?: string;
  /** Agent 在入口节点本机接收流量的地址。Owner-only。 */
  bind_address?: string;
  /** 客户端访问的公网 IP、域名或上游入口。 */
  access_host: string;
  port_start?: number;
  port_end?: number;
  allow_new_forwards: boolean;
  enabled: boolean;
  tenant_ids?: string[];
  resource_version: number;
  created_at: string;
  updated_at: string;
  forwards_count: number;
  desired_forwards?: number;
  applied_forwards?: number;
  ports_used: number;
  ports_available: number;
}

export interface LineInput {
  name: string;
  type: LineType;
  ingress_node_id: string;
  exit_node_id?: string;
  /** Historic compatibility field intentionally omitted by new UI requests. */
  listen_address?: string;
  bind_address: string;
  access_host: string;
  port_start: number;
  port_end: number;
  tenant_ids: string[];
  allow_new_forwards: boolean;
  resource_version?: number;
}

/* ---------------------------------- 节点 ---------------------------------- */

export type NodeStatus = "pending" | "needs_configuration" | "online" | "offline" | "revoked";

export type NodeRole = "ingress" | "exit";

interface NodeCapacity {
  max_forwards: number;
  ingress_bits_per_second?: number;
  egress_bits_per_second?: number;
}

export interface NodeProtocolBlocks {
  http: boolean;
  https: boolean;
  socks: boolean;
  tls: boolean;
}

interface NodeObservedAddress {
  address: string;
  interface_name: string;
  scope: string;
  default_route: boolean;
}

export interface L4WayNode extends ResourceState {
  id: string;
  status: NodeStatus;
  agent_version: string | null;
  desired_generation: number;
  applied_generation: number;
  last_seen_at: string | null;
  labels: string[];
  listen_ips: string[];
  line_bind_addresses: string[];
  observed_addresses: NodeObservedAddress[];
  forwards_count: number;
  lines_count: number;
  protocol_blocks: NodeProtocolBlocks;
  applied_protocol_blocks: NodeProtocolBlocks | null;
  protocol_blocks_sync: SyncStatus;
  created_at: string;
  resource_version: number;
  configured: boolean;
  enabled: boolean;
  allow_new_work: boolean;
  roles: NodeRole[];
  failure_domain: string;
  capacity: NodeCapacity;
  schema_compatible: boolean;
  cleanup_capable: boolean;
  capabilities: unknown;
  supported_schema_versions: number[];
  revoked_at?: string | null;
  updated_at?: string;
}

export interface NodeConfigurationUpdate {
  resource_version: number;
  allow_new_work?: boolean;
  enabled?: boolean;
  roles?: NodeRole[];
  listen_ips?: string[];
  labels?: Record<string, string>;
  failure_domain?: string;
  capacity?: NodeCapacity;
}

type FabricTransport = "wireguard" | "direct_l3" | "gre";

/** Owner-only summary of one reciprocal node-to-node carrier. */
export interface FabricConnection {
  id: string;
  first_node_id: string;
  second_node_id: string;
  transport: FabricTransport;
  link_cidr: string;
  mtu: number;
  persistent_keepalive_seconds: number;
  /** false means it was created by an advanced deployment path and is read-only in the console. */
  managed: boolean;
  resource_version: number;
}

export interface FabricConnectionCreateInput {
  resource_version: number;
  first_node_id: string;
  second_node_id: string;
  first_endpoint: string;
  second_endpoint: string;
  first_listen_port: number;
  second_listen_port: number;
  link_cidr: string;
  mtu?: number;
  persistent_keepalive_seconds?: number;
}

export interface NodeProtocolBlocksUpdate {
  resource_version: number;
  protocol_blocks: NodeProtocolBlocks;
}

export interface NodeProtocolBlocksResult {
  desired: NodeProtocolBlocks;
  applied: NodeProtocolBlocks;
  sync_status: SyncStatus;
  rollout?: RolloutReceipt;
}

export interface NodeConfigurationResult {
  node_id: string;
  desired_status: string;
  sync_status: SyncStatus;
  rollout?: RolloutReceipt;
}

export interface InstallCommandRequest {
  node_id: string;
  /** token 有效期，秒 */
  token_ttl_seconds: number;
}

export interface InstallCommand {
  node_id: string;
  token_id: string;
  command: string;
  bundle_base64: string;
  expires_at: string;
  prerequisite?: string;
}

export interface NodeActionResponse {
  node_id: string;
  status: "restarting" | "uninstalled";
  message: string;
}

/* ---------------------------------- 租户 ---------------------------------- */

export type TenantStatus = "active" | "disabled";
type TrafficQuotaMode = "unlimited" | "lifetime" | "monthly";

export interface TenantPolicy {
  allowed_protocols: Protocol[];
  max_forwards: number;
  ingress_rate_limit_bps: number | null;
  egress_rate_limit_bps: number | null;
  traffic_quota_bytes: number | null;
  traffic_quota_mode: TrafficQuotaMode;
  allow_private_targets: boolean;
  denied_target_cidrs: string[];
}

export interface Tenant {
  id: string;
  username: string;
  display_name: string;
  status: TenantStatus;
  forwards_count: number;
  lines_count?: number;
  quota_summary?: { mode: TrafficQuotaMode; bytes: number };
  last_login_at?: string | null;
  active_sessions?: Array<{ source_ip: string; started_at: string; last_seen_at: string; expires_at: string }>;
  expires_at: string | null;
  created_at: string;
  resource_version: number;
}

export interface TenantCreateInput {
  username: string;
  display_name: string;
  password: string;
  policy: TenantPolicy;
}

export interface TenantUpdateInput {
  status?: TenantStatus;
  expires_at?: string | null;
  resource_version: number;
}

export interface TenantPasswordResetInput {
  password: string;
}

export interface TenantPolicyResponse {
  tenant_id: string;
  resource_version: number;
  policy: TenantPolicy;
}

export interface TenantPolicyUpdate {
  resource_version: number;
  policy: Partial<TenantPolicy>;
}

/* ---------------------------------- 审计 ---------------------------------- */

export type AuditResult = "success" | "failure" | "denied";

export interface AuditEvent {
  id: string;
  created_at: string;
  actor: string;
  actor_role: Role;
  action: string;
  resource_type: string;
  resource_id: string;
  resource_name: string;
  result: AuditResult;
  source_ip: string;
  detail: Record<string, unknown>;
}

export interface AuditListQuery {
  page?: number;
  page_size?: number;
  action?: string;
  result?: AuditResult | "";
  actor?: string;
}

/* ---------------------------------- 流量 ---------------------------------- */

interface UsageSeriesPoint {
  ts: string;
  /** 客户端 → 目标。 */
  upload_bytes: number;
  /** 目标 → 客户端。 */
  download_bytes: number;
  bytes: number;
}

export interface UsageByForward {
  forward_id: string;
  name: string;
  /** 展示用协议，例如 TCP 或 TCP / UDP。 */
  protocol: string;
  upload_bytes: number;
  download_bytes: number;
  bytes: number;
}

export interface UsageByLine {
  line_id: string;
  name: string;
  upload_bytes: number;
  download_bytes: number;
  bytes: number;
}

export interface UsageByNode {
  node_id: string;
  name: string;
  upload_bytes: number;
  download_bytes: number;
  bytes: number;
}

export interface UsageByTenant {
  tenant_id: string;
  name: string;
  upload_bytes: number;
  download_bytes: number;
  bytes: number;
}

export interface UsageSummary {

  /** account 表示当前租户；platform 表示管理员的全平台视图。 */
  scope: "account" | "platform";
  measurement: string;
  range_days: number;
  series: UsageSeriesPoint[];
  by_forward: UsageByForward[];
  by_line: UsageByLine[];
  /** 仅管理员会收到该字段的内容，避免租户获取节点拓扑。 */
  by_node: UsageByNode[];
  /** 仅管理员会收到该字段的内容。 */
  by_tenant: UsageByTenant[];
  history: {
    used_bytes: number;
    upload_bytes: number;
    download_bytes: number;
  };
  quota: {
    mode: TrafficQuotaMode;
    used_bytes: number;
    upload_bytes: number;
    download_bytes: number;
    quota_bytes: number | null;
    /** 月度额度的 UTC 自然月边界；累计/无限时为空。 */
    period_start: string | null;
    period_end: string | null;
  };
  rate_limit_mbps: number | null;
  expires_at: string | null;
}

/* ---------------------------------- 系统 ---------------------------------- */

interface SummaryCounts {
  lines_total: number;
  lines_unhealthy: number;
  forwards_total: number;
  forwards_running: number;
  cleanup_pending: number;
  cleanup_failed: number;
  nodes_total?: number;
  nodes_revoked?: number;
  nodes_online?: number;
  nodes_needing_configuration?: number;
  nodes_upgrade_required?: number;
  tenants_total?: number;
  tenants_active?: number;
}

interface SummaryAttention {
  code: string;
  count: number;
}

export interface PlatformSummary {
  role: Role;
  counts: SummaryCounts;
  attention: SummaryAttention[];
  state: ResourceState;
  /** Owner-only. */
  plan_revision?: number;
}

export interface SystemStatus {
  controller_version: string;
  agent_min_version: string;
  encryption: string;
  uptime_seconds: number;
  sqlite: {
    path: string;
    size_bytes: number;
    wal_enabled: boolean;
    healthy: boolean;
  };
  backup_configured: boolean;
  last_backup_at: string | null;
  nodes_online: number;
  nodes_total: number;
  node_install_configured: boolean;
  signed_release_configured: boolean;
  nodes_upgrade_required: number;
  cleanup_tasks_pending: number;
}

export interface BackupResult {
  backup_id: string;
  created_at: string;
  size_bytes: number;
}

/* --------------------------------- 通用 ---------------------------------- */

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
}

export interface ApiSuccess<T> {
  data: T;
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
  };
}

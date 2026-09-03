import { apiConfig, request, requestDownload } from "./client";
import type {
  AuditEvent,
  AuditListQuery,
  AuditResult,
  BackupResult,
  Paginated,
  PlatformSummary,
  SystemSettings,
  SystemSettingsInput,
  SystemStatus,
  UsageSummary,
} from "./types";

interface RawAuditEvent {
  id: number | string;
  created_at: string;
  actor_username: string;
  actor_role?: "owner" | "tenant";
  action: string;
  resource_type: string;
  resource_id?: string;
  resource_name?: string;
  outcome: "success" | "denied" | "error";
  source_ip?: string;
  detail?: Record<string, unknown>;
}

export async function listAudit(query: AuditListQuery): Promise<Paginated<AuditEvent>> {
  if (apiConfig.USE_MOCK) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== "") params.set(key, String(value));
    }
    const encoded = params.toString();
    return request<Paginated<AuditEvent>>(`/audit${encoded ? `?${encoded}` : ""}`);
  }
  const page = Math.max(1, query.page ?? 1);
  const pageSize = Math.max(1, query.page_size ?? 20);
  const params = new URLSearchParams({ limit: String(pageSize), offset: String((page - 1) * pageSize) });
  if (query.actor?.trim()) params.set("actor", query.actor.trim());
  if (query.action) params.set("action", query.action);
  if (query.result) params.set("result", query.result);
  const raw = await request<{ items: RawAuditEvent[]; total: number }>(`/audit?${params.toString()}`);
  const items = raw.items.map((event): AuditEvent => ({
      id: String(event.id),
      created_at: event.created_at,
      actor: event.actor_username || "system",
      actor_role: event.actor_role === "tenant" ? "tenant" : "owner",
      action: event.action,
      resource_type: event.resource_type,
      resource_id: event.resource_id ?? "",
      resource_name: event.resource_name || event.resource_id || event.resource_type,
      result: (event.outcome === "error" ? "failure" : event.outcome) as AuditResult,
      source_ip: event.source_ip ?? "",
      detail: event.detail ?? {},
    }));
  return { items, total: raw.total, page, page_size: pageSize };
}

export function getUsage(days: 7 | 30 | 90) {
  return request<UsageSummary>(`/usage?days=${days}`);
}

export function getSystemStatus() {
  return request<SystemStatus>("/system/status");
}

export function getSystemSettings() {
  return request<SystemSettings>("/system/settings");
}

export function updateSystemSettings(input: SystemSettingsInput) {
  return request<SystemSettings>("/system/settings", { method: "PUT", body: input });
}

export function getSummary() {
  return request<PlatformSummary>("/summary");
}

export function createBackup() {
  return request<BackupResult>("/system/backup", { method: "POST", body: {} });
}

export function downloadBackup() {
  return requestDownload("/system/backup/download", "l4way-backup.tar.gz");
}

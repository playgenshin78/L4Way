import { makeIdempotencyKey, request } from "./client";
import type { Line, LineInput, ResourceState } from "./types";

type RawLine = Omit<Line, keyof ResourceState> & Partial<ResourceState>;

function toLine(raw: RawLine | Line): Line {
  if (
    typeof raw.desired_status !== "string" ||
    typeof raw.sync_status !== "string" ||
    typeof raw.node_status !== "string" ||
    typeof raw.reachability !== "string" ||
    typeof raw.operation_status !== "string" ||
    !Array.isArray(raw.allowed_actions) ||
    !Array.isArray(raw.blocked_reasons)
  ) {
    throw new Error(`Controller returned line ${raw.id} without the v2.0 resource state`);
  }
  if (typeof raw.access_host !== "string") {
    throw new Error(`Controller returned line ${raw.id} without access_host`);
  }
  return {
    ...raw,
    desired_status: raw.desired_status,
    sync_status: raw.sync_status,
    node_status: raw.node_status,
    reachability: raw.reachability,
    operation_status: raw.operation_status,
    bind_address: raw.bind_address,
    allow_new_forwards: raw.allow_new_forwards,
    enabled: raw.enabled ?? raw.allow_new_forwards,
    tenant_ids: raw.tenant_ids ?? [],
    forwards_count: raw.forwards_count ?? 0,
    ports_used: raw.ports_used ?? 0,
    ports_available: raw.ports_available ?? 0,
    allowed_actions: raw.allowed_actions,
    blocked_reasons: raw.blocked_reasons,
  };
}

export async function listLines(): Promise<Line[]> {
	const items: Line[] = [];
	const pageSize = 200;
	for (let offset = 0; ; offset += pageSize) {
		const result = await request<{ items: RawLine[]; total: number }>(`/lines?limit=${pageSize}&offset=${offset}`);
		items.push(...result.items.map(toLine));
		if (items.length >= result.total || result.items.length === 0) return items;
	}
}

export async function createLine(input: LineInput, idempotencyKey = makeIdempotencyKey()): Promise<Line> {
  return toLine(
    await request<RawLine>("/lines", {
      method: "POST",
      body: input,
      idempotencyKey,
    }),
  );
}

export async function updateLine(id: string, input: LineInput): Promise<Line> {
  return toLine(await request<RawLine>(`/lines/${encodeURIComponent(id)}`, { method: "PATCH", body: input }));
}

export async function deleteLine(id: string, resourceVersion: number): Promise<void> {
  await request<void>(`/lines/${encodeURIComponent(id)}?resource_version=${encodeURIComponent(String(resourceVersion))}`, {
    method: "DELETE",
  });
}

import { makeIdempotencyKey, request } from "./client";
import type { Line, LineInput } from "./types";

interface RawLine {
  id: string;
  name: string;
  type?: "direct" | "relay";
  ingress_node_id?: string;
  exit_node_id?: string;
  listen_address?: string;
  port_start?: number;
  port_end?: number;
  allow_new_forwards?: boolean;
  enabled?: boolean;
  tenant_ids?: string[];
  resource_version: number;
  created_at: string;
  updated_at: string;
}

function toLine(raw: RawLine): Line {
  return {
    ...raw,
    allow_new_forwards: raw.allow_new_forwards ?? raw.enabled ?? false,
    tenant_ids: raw.tenant_ids ?? [],
  };
}

export async function listLines(): Promise<Line[]> {
  const result = await request<{ items: RawLine[] }>("/lines");
  return result.items.map(toLine);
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

// Transitional internal aliases. No UI uses these names.
export const listTunnels = listLines;
export const createTunnel = createLine;
export const updateTunnel = updateLine;
export const deleteTunnel = deleteLine;

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { changePassword, logout } from "@/lib/api/auth";
import { apiConfig, __setFetcherForTest, setCsrfToken } from "@/lib/api/client";
import { listForwards, updateForward } from "@/lib/api/forwards";
import { createInstallCommand } from "@/lib/api/nodes";
import { createTenant, getTenantPolicy, listTenants } from "@/lib/api/tenants";
import type { TenantPolicy } from "@/lib/api/types";

const originalMock = apiConfig.USE_MOCK;

function data(value: unknown, status = 200) {
  return new Response(JSON.stringify({ data: value }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  apiConfig.USE_MOCK = false;
  setCsrfToken("csrf-test");
});

afterEach(() => {
  apiConfig.USE_MOCK = originalMock;
  __setFetcherForTest(null);
  setCsrfToken("");
});

describe("真实 Controller 契约适配", () => {
  const state = {
    desired_status: "active",
    sync_status: "in_sync",
    node_status: "online",
    reachability: "unknown",
    operation_status: "ready",
    allowed_actions: ["edit", "edit_port", "pause", "delete"],
    blocked_reasons: [],
  };

  it("接受 204 无响应体", async () => {
    __setFetcherForTest(async () => new Response(null, { status: 204 }));
    await expect(logout()).resolves.toBeUndefined();
  });

  it("映射线路转发，并在 PATCH 时不回传节点拓扑", async () => {
    const requests: Array<{ method: string; body: unknown }> = [];
    const rawForward = {
      ...state,
      id: "fwd_a",
      tenant_id: "tenant_a",
      line_id: "line_a",
      line_name: "欧洲线路",
      protocols: ["tcp"],
      listen: { address: "10.0.0.10", port: 20000 },
      bind_endpoint: { address: "10.0.0.10", port: 20000 },
      access_endpoint: { address: "198.51.100.10", port: 20000 },
      target: { address: "192.0.2.10", port: 443 },
      lifecycle: "active",
      resource_version: 3,
      editable: true,
      port_editable: true,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
      rate_limit: {
        ingress_bits_per_second: 10_000_000,
        egress_bits_per_second: 10_000_000,
        burst_bytes: 125_000,
      },
      traffic_quota: { bytes: 1_000_000, policy: "pause" },
    };
    __setFetcherForTest(async (_input, init) => {
      const method = init?.method ?? "GET";
      requests.push({ method, body: init?.body ? JSON.parse(String(init.body)) : null });
      if (method === "GET") return data(rawForward);
      return data({ forward: { ...rawForward, lifecycle: "paused", desired_status: "paused", sync_status: "syncing", resource_version: 4 }, rollout: { scheduled: true, revision: 8 } });
    });

    const updated = await updateForward("fwd_a", { enabled: false, resource_version: 3 });
    expect(updated.status).toBe("paused");
    expect(updated.sync_status).toBe("syncing");
    expect(updated.access_endpoint).toEqual({ address: "198.51.100.10", port: 20000 });
    expect(requests[0].body).toMatchObject({
      enabled: false,
      resource_version: 3,
    });
    expect(requests[0].body).not.toHaveProperty("path_mode");
    expect(requests[0].body).not.toHaveProperty("ingress_node_id");
  });

  it("在客户端完成真实列表分页和筛选", async () => {
    __setFetcherForTest(async () =>
      data({
        items: [
          {
            ...state,
            id: "fwd_tcp",
            tenant_id: "tenant_a",
            line_id: "line_a",
            line_name: "欧洲线路",
            protocols: ["tcp"],
            listen: { address: "10.0.0.10", port: 20000 },
            access_endpoint: { address: "198.51.100.10", port: 20000 },
            target: { address: "192.0.2.10", port: 443 },
            lifecycle: "active",
            resource_version: 1,
            editable: true,
            port_editable: true,
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
          },
          {
            ...state,
            id: "fwd_udp",
            tenant_id: "tenant_a",
            line_id: "line_a",
            line_name: "欧洲线路",
            protocols: ["udp"],
            listen: { address: "10.0.0.10", port: 20001 },
            access_endpoint: { address: "198.51.100.10", port: 20001 },
            target: { address: "192.0.2.11", port: 53 },
            lifecycle: "paused",
            resource_version: 1,
            editable: true,
            port_editable: true,
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
          },
        ],
      }),
    );
    const result = await listForwards({ page: 1, page_size: 10, protocol: "udp" });
    expect(result.total).toBe(1);
    expect(result.items[0].id).toBe("fwd_udp");
  });

  it("将租户初始策略原子发送，并适配节点安装命令字段", async () => {
    const bodies: unknown[] = [];
    const policy: TenantPolicy = {
      allowed_protocols: ["tcp", "udp"],
      max_forwards: 5,
      ingress_rate_limit_bps: null,
      egress_rate_limit_bps: null,
      traffic_quota_bytes: null,
      traffic_quota_mode: "unlimited",
      allow_private_targets: false,
      denied_target_cidrs: [],
    };
    __setFetcherForTest(async (input, init) => {
      bodies.push(init?.body ? JSON.parse(String(init.body)) : null);
      const path = String(input);
      if (path.endsWith("/tenants")) {
        return data({
          tenant: {
            id: "tenant_a",
            name: "Alice",
            username: "alice",
            display_name: "Alice",
            status: "active",
            forwards_count: 0,
            created_at: "2026-01-01T00:00:00Z",
            resource_version: 1,
          },
        }, 201);
      }
      return data({
        node_id: "node_a",
        install_command: "sudo ./l4way-agent install --bundle-base64 'abc'",
        bundle_base64: "abc",
        expires_at: "2026-01-01T00:15:00Z",
      }, 201);
    });

    const tenant = await createTenant({ username: "alice", display_name: "Alice", password: "long-password", policy });
    const command = await createInstallCommand({ node_id: "node_a", token_ttl_seconds: 900 });
    expect(tenant.username).toBe("alice");
    expect(bodies[0]).toMatchObject({ name: "Alice", policy: { max_forwards: 5, denied_target_cidrs: [] } });
    expect(bodies[1]).toEqual({ node_id: "node_a", ttl_seconds: 900 });
    expect(command.command).toContain("--bundle-base64");
    expect(command.bundle_base64).toBe("abc");
  });

  it("将 Controller 返回的空租户策略字段归一化为默认值", async () => {
    __setFetcherForTest(async () =>
      data({
        tenant_id: "tenant_a",
        resource_version: 1,
        allowed_protocols: null,
        max_forwards: null,
        ingress_rate_limit_bps: null,
        egress_rate_limit_bps: null,
        traffic_quota_bytes: null,
        denied_target_cidrs: null,
      }),
    );

    const result = await getTenantPolicy("tenant_a");
    expect(result.policy).toMatchObject({
      allowed_protocols: [],
      allow_private_targets: false,
      denied_target_cidrs: [],
    });
  });

  it("将租户分页转换为 Controller 的 limit/offset 并保留总数", async () => {
    let requestedPath = "";
    __setFetcherForTest(async (input) => {
      requestedPath = String(input);
      return data({
        items: [{
          id: "tenant_21", name: "Tenant 21", username: "tenant21", display_name: "Tenant 21",
          status: "active", forwards_count: 0, created_at: "2026-01-01T00:00:00Z", resource_version: 1,
        }],
        total: 41,
      });
    });

    const result = await listTenants({ page: 3, page_size: 10 });
    expect(requestedPath).toContain("/tenants?limit=10&offset=20");
    expect(result).toMatchObject({ page: 3, page_size: 10, total: 41 });
    expect(result.items[0]?.id).toBe("tenant_21");
  });

  it("修改密码使用受 CSRF 保护的 204 API", async () => {
    const requests: Array<{ path: string; method?: string; body: unknown }> = [];
    __setFetcherForTest(async (input, init) => {
      requests.push({ path: String(input), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : null });
      return new Response(null, { status: 204 });
    });

    await expect(changePassword({ current_password: "old-password", new_password: "new-password-123" })).resolves.toBeUndefined();
    expect(requests).toEqual([
      {
        path: "/api/v1/auth/password",
        method: "POST",
        body: { current_password: "old-password", new_password: "new-password-123" },
      },
    ]);
  });
});

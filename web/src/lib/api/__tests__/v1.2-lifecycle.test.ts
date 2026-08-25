import { beforeEach, describe, expect, it } from "vitest";

import { deleteForward, getForward, listForwards, updateForward } from "@/lib/api/forwards";
import { abandonOperation, listOperations } from "@/lib/api/operations";
import { loginAs, resetTestState } from "@/test/utils";

describe("v1.2 地址与转发生命周期契约", () => {
  beforeEach(resetTestState);

  it("租户只收到客户端访问地址，节点接收地址保持 Owner-only", async () => {
    await loginAs("alice");
    const tenantForward = (await listForwards({ page: 1, page_size: 100 })).items.find((item) => item.id === "fw-0001")!;

    expect(tenantForward.access_endpoint).toEqual({ address: "203.0.113.10", port: 20001 });
    expect(tenantForward.listen).toBeUndefined();
    expect(tenantForward.bind_endpoint).toBeUndefined();
    expect(tenantForward.ingress_node_id).toBeUndefined();
    expect(JSON.stringify(tenantForward)).not.toContain("10.0.0.10");

    await loginAs("owner");
    const ownerForward = await getForward(tenantForward.id);
    expect(ownerForward.access_endpoint.address).toBe("203.0.113.10");
    expect(ownerForward.bind_endpoint?.address).toBe("10.0.0.10");
  });

  it("运行中的转发可只提交新入口端口，并保留公网访问地址与私网绑定地址的分离", async () => {
    await loginAs("alice");
    const current = (await listForwards({ page: 1, page_size: 100 })).items.find((item) => item.id === "fw-0001")!;
    expect(current.allowed_actions).toContain("edit_port");

    const updated = await updateForward(current.id, {
      listen: { port: 20004 },
      resource_version: current.resource_version,
    });
    expect(updated.access_endpoint).toEqual({ address: "203.0.113.10", port: 20004 });
    expect(updated.resource_version).toBe(current.resource_version + 1);

    await loginAs("owner");
    const ownerView = await getForward(current.id);
    expect(ownerView.bind_endpoint).toEqual({ address: "10.0.0.10", port: 20004 });
  });

  it("平滑删除保持业务对象可见，立即删除移出列表并生成可幂等查询的清理任务", async () => {
    await loginAs("alice");
    const current = (await listForwards({ page: 1, page_size: 100 })).items.find((item) => item.id === "fw-0001")!;

    const draining = await deleteForward({ id: current.id, mode: "drain", resourceVersion: current.resource_version, drainSeconds: 60 });
    expect(draining.forward?.lifecycle).toBe("draining");
    expect((await listForwards({ page: 1, page_size: 100 })).items.some((item) => item.id === current.id)).toBe(true);

    const forced = await deleteForward({ id: current.id, mode: "force", resourceVersion: draining.forward!.resource_version });
    expect(forced.cleanup_task).toMatchObject({ mode: "force", resource_id: current.id, operation_status: "cleaning" });
    expect((await listForwards({ page: 1, page_size: 100 })).items.some((item) => item.id === current.id)).toBe(false);
    expect((await listOperations()).some((operation) => operation.kind === "forward_cleanup" && operation.resource_id === current.id)).toBe(true);

    const retry = await deleteForward({ id: current.id, mode: "force", resourceVersion: draining.forward!.resource_version });
    expect(retry.idempotent).toBe(true);
    expect(retry.cleanup_task?.id).toBe(forced.cleanup_task?.id);
  });

  it("Owner 明确确认残留风险后可以放弃失败的清理任务", async () => {
    await loginAs("owner");
    const failed = (await listOperations()).find((operation) => operation.kind === "forward_cleanup" && operation.operation_status === "upgrade_required")!;
    expect(failed.allowed_actions).toContain("abandon");

    const abandoned = await abandonOperation(String(failed.id));
    expect(abandoned.operation_status).toBe("abandoned");
    expect(abandoned.blocked_reasons).toContain("residual_rules_may_remain");
  });
});

import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";

import { NodeDetailSheet } from "@/features/nodes/node-detail-sheet";
import { listNodes, updateNodeProtocolBlocks } from "@/lib/api/nodes";
import { loginAs, renderApp, resetTestState } from "@/test/utils";

describe("节点协议拦截", () => {
  beforeEach(resetTestState);

  it("节点列表支持分页，并返回完整的分页信息", async () => {
    await loginAs("owner");

    const firstPage = await listNodes({ page: 1, page_size: 2 });
    const secondPage = await listNodes({ page: 2, page_size: 2 });

    expect(firstPage).toMatchObject({ total: 4, page: 1, page_size: 2 });
    expect(firstPage.items).toHaveLength(2);
    expect(secondPage).toMatchObject({ total: 4, page: 2, page_size: 2 });
    expect(secondPage.items).toHaveLength(2);
    expect(secondPage.items[0]?.id).not.toBe(firstPage.items[0]?.id);
  });

  it("仅管理员可见，连续修改多个开关后只整体保存一次", async () => {
    await loginAs("owner");
    const node = (await listNodes()).items.find((item) => item.id === "fra-01")!;
    const user = userEvent.setup();

    const view = renderApp(<NodeDetailSheet node={node} open onOpenChange={() => {}} isOwner />);
    expect(screen.getByText("协议拦截策略")).toBeInTheDocument();
    expect(screen.getByText(/随机加密数据不会仅因端口或高熵特征被拦截/)).toBeInTheDocument();

    await user.click(screen.getByRole("switch", { name: "拦截 HTTP" }));
    await user.click(screen.getByRole("switch", { name: "拦截 HTTPS" }));
    expect(screen.getByText(/有未保存修改/)).toBeInTheDocument();
    let unchanged = (await listNodes()).items.find((item) => item.id === "fra-01")!;
    expect(unchanged.protocol_blocks).toMatchObject({ http: false, https: false });
    await user.click(screen.getByRole("button", { name: "保存策略" }));
    await waitFor(async () => {
      const updated = (await listNodes()).items.find((item) => item.id === "fra-01")!;
      expect(updated.protocol_blocks).toMatchObject({ http: true, https: true });
    });

    view.unmount();
    renderApp(<NodeDetailSheet node={node} open onOpenChange={() => {}} isOwner={false} />);
    expect(screen.queryByText("协议拦截策略")).not.toBeInTheDocument();
  });

  it("轮询发现并发配置后保留草稿，并用草稿起始版本阻止覆盖", async () => {
    await loginAs("owner");
    const initial = (await listNodes()).items.find((item) => item.id === "fra-01")!;
    const user = userEvent.setup();
    const view = renderApp(<NodeDetailSheet node={initial} open onOpenChange={() => {}} isOwner />);

    await user.click(screen.getByRole("switch", { name: "拦截 HTTP" }));
    await updateNodeProtocolBlocks(initial.id, {
      resource_version: initial.resource_version,
      protocol_blocks: { ...initial.protocol_blocks, tls: true },
    });
    const concurrent = (await listNodes()).items.find((item) => item.id === initial.id)!;
    view.rerender(<NodeDetailSheet node={concurrent} open onOpenChange={() => {}} isOwner />);

    expect(screen.getByRole("switch", { name: "拦截 HTTP" })).toBeChecked();
    expect(screen.getByText(/服务端配置已经变化/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "保存策略" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/数据已变化/);

    const afterConflict = (await listNodes()).items.find((item) => item.id === initial.id)!;
    expect(afterConflict.protocol_blocks.tls).toBe(true);
    expect(afterConflict.protocol_blocks.http).toBe(initial.protocol_blocks.http);
  });

  it("为在线节点提供升级，并在节点仍承载转发时阻止卸载", async () => {
	  await loginAs("owner");
	  const node = (await listNodes()).items.find((item) => item.id === "fra-01")!;
	  renderApp(<NodeDetailSheet node={node} open onOpenChange={() => {}} isOwner />);

	  expect(screen.getByRole("button", { name: "在线升级 Agent" })).toBeEnabled();
	  expect(screen.getByRole("button", { name: "卸载 Agent" })).toBeDisabled();
	  expect(screen.getAllByText(/节点仍承载转发/).length).toBeGreaterThan(0);
  });
});

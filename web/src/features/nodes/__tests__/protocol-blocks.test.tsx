import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import { beforeEach, describe, expect, it } from "vitest";

import { NodeDetailPage } from "@/features/nodes/node-detail-page";
import { ProtocolPolicyEditor } from "@/features/nodes/protocol-policy-editor";
import { listNodes, updateNodeProtocolBlocks } from "@/lib/api/nodes";
import { loginAs, renderApp, resetTestState } from "@/test/utils";

async function node(id = "fra-01") {
  return (await listNodes()).items.find((item) => item.id === id)!;
}

/** 详情页要拿到 :id，所以测试里得给它一条真正的路由 */
function renderNodePage(id: string, tab?: string) {
  return renderApp(
    <Routes>
      <Route path="/nodes/:id" element={<NodeDetailPage />} />
    </Routes>,
    { route: `/nodes/${id}${tab ? `?tab=${tab}` : ""}` },
  );
}

describe("节点协议拦截", () => {
  beforeEach(resetTestState);

  it("连续修改多个开关后只整体保存一次", async () => {
    await loginAs("owner");
    const target = await node();
    const user = userEvent.setup();
    renderApp(<ProtocolPolicyEditor node={target} />);

    expect(screen.getByText("协议拦截策略")).toBeInTheDocument();
    expect(screen.getByText(/随机加密数据不会仅因端口或高熵特征被拦截/)).toBeInTheDocument();

    await user.click(screen.getByRole("switch", { name: "拦截 HTTP" }));
    await user.click(screen.getByRole("switch", { name: "拦截 HTTPS" }));
    expect(screen.getByText(/有未保存修改/)).toBeInTheDocument();

    // 改两个开关期间不能有任何请求落地
    const unchanged = await node();
    expect(unchanged.protocol_blocks).toMatchObject({ http: false, https: false });

    await user.click(screen.getByRole("button", { name: "保存策略" }));
    await waitFor(async () => {
      expect((await node()).protocol_blocks).toMatchObject({ http: true, https: true });
    });
  });

  it("轮询发现并发配置后保留草稿，并用草稿起始版本阻止覆盖", async () => {
    await loginAs("owner");
    const initial = await node();
    const user = userEvent.setup();
    const view = renderApp(<ProtocolPolicyEditor node={initial} />);

    await user.click(screen.getByRole("switch", { name: "拦截 HTTP" }));
    await updateNodeProtocolBlocks(initial.id, {
      resource_version: initial.resource_version,
      protocol_blocks: { ...initial.protocol_blocks, tls: true },
    });
    const concurrent = await node();
    view.rerender(<ProtocolPolicyEditor node={concurrent} />);

    expect(screen.getByRole("switch", { name: "拦截 HTTP" })).toBeChecked();
    expect(screen.getByText(/服务端配置已经变化/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "保存策略" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/数据已变化/);

    const afterConflict = await node();
    expect(afterConflict.protocol_blocks.tls).toBe(true);
    expect(afterConflict.protocol_blocks.http).toBe(false);
  });

  it("为在线节点提供升级，并在节点仍承载转发时阻止卸载", async () => {
    await loginAs("owner");
    renderNodePage("fra-01", "maintenance");

    expect(await screen.findByRole("button", { name: /升级 Agent/ })).toBeEnabled();

    // 还承载着转发时卸载不能执行，而且必须说出原因
    const uninstall = screen.getByRole("button", { name: /^卸载$/ });
    expect(uninstall).toBeDisabled();
    expect(screen.getByText(/还有转发在跑/)).toBeInTheDocument();
  });
});

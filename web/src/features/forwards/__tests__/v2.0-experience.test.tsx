import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DeleteForwardDialog } from "@/features/forwards/delete-forward-dialog";
import { ForwardFormSheet } from "@/features/forwards/forward-form-sheet";
import { ForwardsPage } from "@/features/forwards/forwards-page";
import { OperationsPage } from "@/features/operations/operations-page";
import { LinesPage } from "@/features/tunnels/tunnels-page";
import { getForward, listForwards } from "@/lib/api/forwards";
import { listTenants } from "@/lib/api/tenants";
import { listLines } from "@/lib/api/tunnels";
import { loginAs, renderApp, resetTestState } from "@/test/utils";

describe("v2.0 关键前端动线", () => {
  beforeEach(resetTestState);

  it("Tenant 转发列表只展示公网客户端访问地址，不泄露节点私网绑定地址", async () => {
    await loginAs("alice");
    renderApp(<ForwardsPage />);

    /* 地址和端口现在是两个独立的可点目标：点 IP 只复制 IP，点端口只复制端口。
       同一个 IP 会出现在多行上，所以用端口做唯一断言。 */
    expect(await screen.findByRole("button", { name: "复制客户端访问地址的端口 20001" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "复制客户端访问地址的地址 203.0.113.10" }).length).toBeGreaterThan(0);
    expect(screen.queryByText(/10\.0\.0\.10/)).not.toBeInTheDocument();
    expect(screen.queryByText(/节点在线|节点离线|节点进度/)).not.toBeInTheDocument();
    /* 表格里不再出现复制图标按钮 */
    expect(screen.queryAllByRole("button", { name: "复制" })).toHaveLength(0);
  });

  it("编辑运行中转发时可以修改入口端口，并按请求提交语义反馈", async () => {
    await loginAs("owner");
    const forward = await getForward("fw-0001");
    const lines = await listLines();
    const tenants = (await listTenants({ page: 1, page_size: 100 })).items;
    const user = userEvent.setup();
    renderApp(<ForwardFormSheet open onOpenChange={() => {}} forward={forward} lines={lines} tenants={tenants} isOwner />);

    const port = await screen.findByLabelText("入口端口");
    expect(port).toBeEnabled();
    await user.clear(port);
    await user.type(port, "20004");
    await user.click(screen.getByRole("button", { name: "保存转发" }));

    await waitFor(async () => expect((await getForward(forward.id)).access_endpoint.port).toBe(20004));
    expect(screen.queryByText(/立即生效|已立即生效/)).not.toBeInTheDocument();
  });

  it("删除界面把平滑删除与立即删除分开，并把 Force 跳转到后台清理任务", async () => {
    await loginAs("owner");
    const forward = await getForward("fw-0001");
    const onOperation = vi.fn();
    const user = userEvent.setup();
    renderApp(<DeleteForwardDialog forward={forward} open onOpenChange={() => {}} onOperation={onOperation} />);

    expect(screen.getByRole("button", { name: /^平滑删除/ })).toHaveTextContent("转发保持可见");
    const force = screen.getByRole("button", { name: /^立即删除/ });
    expect(force).toHaveTextContent("后台清理任务");
    await user.click(force);
    await user.click(screen.getByRole("button", { name: "确认立即删除" }));

    await waitFor(() => expect(onOperation).toHaveBeenCalledOnce());
    expect((await listForwards({ page: 1, page_size: 100 })).items.some((item) => item.id === forward.id)).toBe(false);
  });

  it("线路深链先查看详情，主动编辑后同时展示客户端访问地址与节点接收地址", async () => {
    await loginAs("owner");
    renderApp(<LinesPage />, { route: "/lines?line=line-acme-eu" });

    const detail = await screen.findByRole("dialog");
    expect(within(detail).getByText("203.0.113.10")).toBeInTheDocument();
    expect(within(detail).queryByRole("textbox")).not.toBeInTheDocument();
    await userEvent.setup().click(within(detail).getByRole("button", { name: /编辑线路/ }));
    const dialog = await screen.findByRole("dialog", { name: /编辑线路/ });
    expect(within(dialog).getByLabelText("客户端访问地址")).toHaveValue("203.0.113.10");
    expect(within(dialog).getByRole("combobox", { name: "节点接收地址" })).toHaveTextContent("10.0.0.10");
  });

  it("操作记录直接呈现 upgrade_required、节点错误和放弃清理风险", async () => {
    await loginAs("owner");
    renderApp(<OperationsPage />, { route: "/operations?operation=cleanup-demo-failed" });

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getAllByText("需要升级 Agent").length).toBeGreaterThan(0);
    expect(within(dialog).getByText(/需要升级 Agent 后才能完成清理/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "放弃清理" })).toBeInTheDocument();
  });
});

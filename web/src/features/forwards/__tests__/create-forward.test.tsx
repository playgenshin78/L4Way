import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";

import { ForwardsPage } from "@/features/forwards/forwards-page";
import { loginAs, renderApp, resetTestState } from "@/test/utils";

async function openCreateSheet(user: ReturnType<typeof userEvent.setup>) {
  const button = await screen.findByRole("button", { name: /新建转发/ });
  await waitFor(() => expect(button).toBeEnabled());
  await user.click(button);
  return screen.findByRole("dialog");
}

async function selectAcmeLine(dialog: HTMLElement) {
  const trigger = within(dialog).getByRole("combobox", { name: "线路" });
  const nativeSelect = trigger.parentElement?.querySelector("select");
  expect(nativeSelect).toBeInstanceOf(HTMLSelectElement);
  fireEvent.change(nativeSelect as HTMLSelectElement, { target: { value: "line-acme-eu" } });
}

describe("创建转发表单", () => {
  beforeEach(resetTestState);

  it("tenant 空表单会要求先选择线路、目标和端口", async () => {
    await loginAs("alice");
    const user = userEvent.setup();
    renderApp(<ForwardsPage />);

    const dialog = await openCreateSheet(user);
    await user.click(screen.getByRole("button", { name: "创建转发" }));

    expect(screen.getAllByText("请选择线路").some((element) => element.getAttribute("role") === "alert")).toBe(true);
    expect(screen.getByText("请输入目标地址或域名")).toBeInTheDocument();
    expect(within(dialog).getByText("请输入目标端口")).toBeInTheDocument();
    expect(within(dialog).queryByText(/Expected number|received nan/i)).not.toBeInTheDocument();
    expect(screen.queryByText("入口节点")).not.toBeInTheDocument();
    expect(screen.queryByText("出口节点")).not.toBeInTheDocument();
    expect(screen.queryByText("监听端口")).not.toBeInTheDocument();
  });

  it("tenant 选择线路并填写目标后，自动分配端口并创建成功", async () => {
    await loginAs("alice");
    const user = userEvent.setup();
    renderApp(<ForwardsPage />);
    expect(await screen.findByRole("button", { name: "复制客户端访问地址的端口 20001" })).toBeInTheDocument();

    const dialog = await openCreateSheet(user);
    await selectAcmeLine(dialog);
    await user.type(within(dialog).getByLabelText("目标地址或域名"), "10.0.9.9");
    await user.type(within(dialog).getByLabelText("目标端口"), "8080");
    await user.click(within(dialog).getByRole("button", { name: "创建转发" }));

    expect(await within(dialog).findByText("转发创建请求已提交")).toBeInTheDocument();
    expect(within(dialog).getByText("转发已创建")).toBeInTheDocument();
    expect(within(dialog).getByText("203.0.113.10:20000")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "复制" })).toBeInTheDocument();
  });

  it("tenant 看不到节点拓扑，并只能看到管理员分配的线路", async () => {
    await loginAs("alice");
    const user = userEvent.setup();
    renderApp(<ForwardsPage />);
    const dialog = await openCreateSheet(user);

    expect(within(dialog).getByRole("combobox", { name: "线路" })).toBeInTheDocument();
    expect(within(dialog).queryByLabelText("入口节点")).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText("出口节点")).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText("对外入口 IP")).not.toBeInTheDocument();
    expect(within(dialog).getByText("请选择管理员提供的线路。")).toBeInTheDocument();
  });

  it("违反目标网段策略时显示服务端错误", async () => {
    await loginAs("alice");
    const user = userEvent.setup();
    renderApp(<ForwardsPage />);
    const dialog = await openCreateSheet(user);
    await selectAcmeLine(dialog);
    await user.type(within(dialog).getByLabelText("目标地址或域名"), "10.255.0.2");
    await user.type(within(dialog).getByLabelText("目标端口"), "8080");
    await user.click(within(dialog).getByRole("button", { name: "创建转发" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent("位于禁止网段内");
  });

  it("支持使用域名作为目标", async () => {
    await loginAs("alice");
    const user = userEvent.setup();
    renderApp(<ForwardsPage />);
    const dialog = await openCreateSheet(user);
    await selectAcmeLine(dialog);
    await user.type(within(dialog).getByLabelText("目标地址或域名"), "example.com");
    await user.type(within(dialog).getByLabelText("目标端口"), "443");
    await user.click(within(dialog).getByRole("button", { name: "创建转发" }));

    expect(await within(dialog).findByText("转发创建请求已提交")).toBeInTheDocument();
    expect(within(dialog).getByText("example.com:443")).toBeInTheDocument();
  });

  it("管理员先选择线路，再按需展开高级设置", async () => {
    await loginAs("owner");
    const user = userEvent.setup();
    renderApp(<ForwardsPage />);

    const dialog = await openCreateSheet(user);
    expect(within(dialog).getByRole("combobox", { name: "线路" })).toBeInTheDocument();
    expect(within(dialog).queryByLabelText("入口节点")).not.toBeInTheDocument();
    const advanced = within(dialog).getByText("高级限制").closest("details");
    expect(advanced).not.toBeNull();
    expect(advanced).not.toHaveAttribute("open");
    await user.click(within(dialog).getByText("高级限制"));
    expect(advanced).toHaveAttribute("open");
    expect(within(dialog).getByRole("combobox", { name: "归属" })).toBeInTheDocument();
    expect(within(dialog).getByLabelText("手动指定入口端口")).toBeInTheDocument();
  });

  it("检查目标是按行触发的一次性诊断，结果落在状态列而不是挤掉目标端口", async () => {
    await loginAs("alice");
    const user = userEvent.setup();
    renderApp(<ForwardsPage />);
    await screen.findByRole("button", { name: "复制客户端访问地址的端口 20001" });

    // 默认没有任何检查结果
    expect(screen.queryByText(/12 ms|不可达/)).not.toBeInTheDocument();

    await user.click(screen.getAllByRole("button", { name: /管理转发/ })[0]);
    await user.click(await screen.findByRole("menuitem", { name: /检查目标是否可连接/ }));

    const latency = await screen.findByText("12 ms");
    // 结果落在这一行的状态列里，目标端口没有被它挤掉：仍然是完整、可单独复制的一段
    // 结果落在这一行的状态列里；目标地址列不受影响，端口没有被挤成省略号
    const row = latency.closest("tr") as HTMLElement;
    expect(row).not.toBeNull();
    const target = row.querySelector('[data-label="目标地址"]');
    expect(target?.textContent).toBe("10.0.1.15:25565");
    expect(row).toHaveTextContent("运行中");
    expect(row).toHaveTextContent("检测于");
    await user.click(screen.getByRole("menuitem", { name: "暂停转发" }));
    await user.click(await screen.findByRole("button", { name: "提交暂停请求" }));
    await waitFor(() => expect(row).toHaveTextContent("已暂停"));
    expect(within(row).queryByText("12 ms")).not.toBeInTheDocument();
  });
});

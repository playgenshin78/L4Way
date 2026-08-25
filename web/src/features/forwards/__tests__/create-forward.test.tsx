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
    expect(await screen.findByText("203.0.113.10:20001")).toBeInTheDocument();

    const dialog = await openCreateSheet(user);
    await selectAcmeLine(dialog);
    await user.type(within(dialog).getByLabelText("目标地址或域名"), "10.0.9.9");
    await user.type(within(dialog).getByLabelText("目标端口"), "8080");
    await user.click(within(dialog).getByRole("button", { name: "创建转发" }));

    expect(await within(dialog).findByText("转发创建请求已提交")).toBeInTheDocument();
    expect(within(dialog).getByText("业务对象已创建")).toBeInTheDocument();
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

  it("只在点击后执行一次 TCP 连通检查", async () => {
    await loginAs("alice");
    const user = userEvent.setup();
    renderApp(<ForwardsPage />);

    const checks = await screen.findAllByRole("button", { name: /检查转发 .* 的目标 TCP 端口/ });
    expect(screen.queryByText("检查中")).not.toBeInTheDocument();
    await user.click(checks[0]);
    await waitFor(() => expect(checks[0]).toHaveTextContent("12 ms"));
  });
});

import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";

import { actionLabel, AuditPage } from "@/features/audit/audit-page";
import { loginAs, renderApp, resetTestState } from "@/test/utils";

describe("审计文案", () => {
  beforeEach(resetTestState);

  it("为线路、节点连接和节点配置使用明确的管理动作名称", () => {
    expect(actionLabel("line.create")).toBe("创建线路");
    expect(actionLabel("fabric.connection.create")).toBe("创建节点连接");
    expect(actionLabel("fabric.connection.delete")).toBe("删除节点连接");
    expect(actionLabel("node.configuration.update")).toBe("配置节点");
  });

  it("用可读中文展示操作和详情，不暴露内部字段", async () => {
    await loginAs("owner");
    const user = userEvent.setup();
    renderApp(<AuditPage />);

    const row = await screen.findByRole("row", { name: "查看审计详情 修改租户权限" });
    expect(within(row).getByText("修改租户权限")).toBeInTheDocument();
    expect(within(row).getByText("租户账号")).toBeInTheDocument();
    expect(within(row).queryByText("t-acme")).not.toBeInTheDocument();
    expect(screen.queryByText("tenant.policy.update")).not.toBeInTheDocument();

    await user.click(row);
    const dialog = await screen.findByRole("dialog", { name: "修改租户权限" });
    expect(within(dialog).getByText("转发数量上限")).toBeInTheDocument();
    expect(within(dialog).queryByText("max_forwards")).not.toBeInTheDocument();
    expect(within(dialog).queryByText("t-acme")).not.toBeInTheDocument();
  });
  /*
   * 结果这一列几乎每行都是「成功」。用徽章的话整列都是绿色色块，
   * 真正需要被看见的失败反而淹在里面。概览的最近活动共用同一个组件。
   */
  it("结果用圆点加文字，不是徽章", async () => {
    await loginAs("owner");
    renderApp(<AuditPage />);

    const row = await screen.findByRole("row", { name: "查看审计详情 修改租户权限" });
    const cell = within(row).getByText("成功");
    expect(cell).toBeInTheDocument();
    expect(cell.closest("[class*='rounded-full'][class*='border']")).toBeNull();
    expect(cell.querySelector("span[class*='rounded-full']")).not.toBeNull();
  });
});

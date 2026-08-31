import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { UsagePage } from "@/features/usage/usage-page";
import { loginAs, renderApp, resetTestState } from "@/test/utils";

// 图表尺寸由浏览器布局决定；这里仅验证页面信息结构，避免 jsdom 的零尺寸警告干扰测试输出。
vi.mock("recharts", () => ({
  Area: () => null,
  AreaChart: () => null,
  CartesianGrid: () => null,
  ResponsiveContainer: () => null,
  Tooltip: () => null,
  XAxis: () => null,
  YAxis: () => null,
}));

describe("流量页面", () => {
  beforeEach(resetTestState);

  it("管理员可按转发、线路、节点和租户查看流量，并区分历史累计与所选周期", async () => {
    await loginAs("owner");
    const user = userEvent.setup();
    renderApp(<UsagePage />);

    expect(await screen.findByText("每日流量趋势")).toBeInTheDocument();
    // 两种口径要同时在场且能分辨：周期数字在指标条上，历史累计在指标条外单独一行
    expect(screen.getByText("所选周期用量")).toBeInTheDocument();
    expect(screen.getByText("日均用量")).toBeInTheDocument();
    expect(screen.getByText(/^历史累计/)).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "按转发" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "按线路" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "按节点" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "按租户" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "每页显示条数" })).toHaveTextContent("每页 10 条");
    expect(screen.getByText("TCP / UDP")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "按线路" }));
    expect(await screen.findByText("欧洲中转线路")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "按租户" }));
    expect(await screen.findByText("Acme 游戏加速")).toBeInTheDocument();
  });

  it("租户不显示节点统计入口", async () => {
    await loginAs("alice");
    renderApp(<UsagePage />);

    expect(await screen.findByRole("tab", { name: "按转发" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "按线路" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "按节点" })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "按租户" })).not.toBeInTheDocument();
  });
});

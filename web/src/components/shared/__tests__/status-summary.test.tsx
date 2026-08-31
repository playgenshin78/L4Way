import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { StatusSummary } from "@/components/shared/resource-state";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ResourceState } from "@/lib/api/types";

function state(overrides: Partial<ResourceState> = {}): ResourceState {
  return {
    desired_status: "active",
    sync_status: "in_sync",
    node_status: "online",
    reachability: "unknown",
    operation_status: "ready",
    allowed_actions: [],
    blocked_reasons: [],
    ...overrides,
  } as ResourceState;
}

function show(value: ResourceState, showNodeStatus = true) {
  return render(
    <TooltipProvider delayDuration={0}>
      <StatusSummary state={value} showNodeStatus={showNodeStatus} />
    </TooltipProvider>,
  );
}

/** 徽章是带描边的圆角块；健康态下应该一个都不渲染 */
function badgeCount(container: HTMLElement) {
  return container.querySelectorAll("div.rounded-md.border").length;
}

describe("StatusSummary", () => {
  it("一切正常时只显示一个安静的圆点加一个词，不堆徽章", () => {
    const { container } = show(state());

    expect(screen.getByText("运行中")).toBeInTheDocument();
    expect(badgeCount(container)).toBe(0);
    // 「已同步」「节点在线」这类"没事发生"的信息不该占据视觉重量
    expect(screen.queryByText("已同步")).not.toBeInTheDocument();
    expect(screen.queryByText("节点在线")).not.toBeInTheDocument();
  });

  it("目标状态正常时保持安静，异常轴是行里唯一的彩色块", () => {
    const { container } = show(state({ sync_status: "error" }));

    expect(screen.getByText("同步失败")).toBeInTheDocument();
    expect(screen.getByText("运行中")).toBeInTheDocument();
    expect(badgeCount(container)).toBe(1);
    expect(screen.queryByText("节点在线")).not.toBeInTheDocument();
  });

  it("showNodeStatus 关闭时不泄露任何节点信息", () => {
    show(state({ node_status: "offline" }), false);
    expect(screen.queryByText(/节点在线|节点离线/)).not.toBeInTheDocument();
  });

  it("可达性未检测不算异常，不该被当成问题显示", () => {
    const { container } = show(state({ reachability: "unknown" }));
    expect(badgeCount(container)).toBe(0);
  });
});

describe("StatusSummary · 去重与溢出", () => {
  it("同一个词不重复显示：吊销时三个轴都是 revoked，只出现一次", () => {
    show(state({ desired_status: "revoked", node_status: "revoked", operation_status: "revoked", sync_status: "in_sync" }));
    // 修复前这里会连着渲染三个「身份已吊销」
    expect(screen.getAllByText("身份已吊销")).toHaveLength(1);
  });

  it("最严重的一个用徽章领头，其余收进 +N 而不是撑破行高", () => {
    const { container } = show(state({ sync_status: "syncing", node_status: "offline" }));

    // 表格行高是固定的：三个状态硬塞进去只会撑成两行，或者被截成「等待连扌」
    expect(badgeCount(container)).toBe(1);
    expect(screen.getByText("节点离线")).toBeInTheDocument();
    expect(screen.getByText("+1")).toBeInTheDocument();
  });

  /*
   * 这条守住的是：收起来不等于丢掉。
   * 同步中 + 节点离线 + 需要升级 Agent 是三个不同的问题，
   * 一个都不能因为放不下就消失。
   */
  it("被收起的状态仍然可以读到，一个都没丢", async () => {
    const user = userEvent.setup();
    show(
      state({
        desired_status: "accepting_new_work",
        sync_status: "syncing",
        node_status: "offline",
        operation_status: "upgrade_required",
      }),
    );

    // 领头的是最严重的那个
    expect(screen.getByText("节点离线")).toBeInTheDocument();

    await user.hover(screen.getByText("+2"));
    await waitFor(() => {
      expect(screen.getByText("需要升级 Agent")).toBeInTheDocument();
      expect(screen.getByText("同步中")).toBeInTheDocument();
    });
  });
});

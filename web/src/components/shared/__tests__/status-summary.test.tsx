import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { StatusSummary } from "@/components/shared/resource-state";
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

/** 徽章是带描边的圆角块；健康态下应该一个都不渲染 */
function badgeCount(container: HTMLElement) {
  return container.querySelectorAll("div.rounded-md.border").length;
}

describe("StatusSummary", () => {
  it("一切正常时只显示一个安静的圆点加一个词，不堆徽章", () => {
    const { container } = render(<StatusSummary state={state()} />);

    expect(screen.getByText("运行中")).toBeInTheDocument();
    expect(badgeCount(container)).toBe(0);
    // 「已同步」「节点在线」这类"没事发生"的信息不该占据视觉重量
    expect(screen.queryByText("已同步")).not.toBeInTheDocument();
    expect(screen.queryByText("节点在线")).not.toBeInTheDocument();
  });

  it("目标状态正常时保持安静，异常轴是行里唯一的彩色块", () => {
    const { container } = render(<StatusSummary state={state({ sync_status: "error" })} />);

    expect(screen.getByText("同步失败")).toBeInTheDocument();
    // 「运行中」退回圆点 + 文字，不占徽章；整行只剩一个彩色块，异常无处可藏
    expect(screen.getByText("运行中")).toBeInTheDocument();
    expect(badgeCount(container)).toBe(1);
    expect(screen.queryByText("节点在线")).not.toBeInTheDocument();
  });

  it("多个异常时按严重程度排序，失败排在进行中前面", () => {
    render(<StatusSummary state={state({ sync_status: "syncing", node_status: "offline" })} />);

    const text = screen.getByLabelText("资源状态").textContent ?? "";
    expect(text.indexOf("节点离线")).toBeLessThan(text.indexOf("同步中"));
  });

  it("showNodeStatus 关闭时不泄露任何节点信息", () => {
    render(<StatusSummary state={state({ node_status: "offline" })} showNodeStatus={false} />);

    expect(screen.queryByText(/节点在线|节点离线/)).not.toBeInTheDocument();
  });

  it("可达性未检测不算异常，不该被当成问题显示", () => {
    const { container } = render(<StatusSummary state={state({ reachability: "unknown" })} />);
    expect(badgeCount(container)).toBe(0);
  });
});

describe("StatusSummary · 去重与排列", () => {
  it("同一个词不重复显示：吊销时三个轴都是 revoked，只出现一次", () => {
    render(
      <StatusSummary
        state={state({ desired_status: "revoked", node_status: "revoked", operation_status: "revoked", sync_status: "in_sync" })}
      />,
    );
    // 修复前这里会连着渲染三个「身份已吊销」
    expect(screen.getAllByText("身份已吊销")).toHaveLength(1);
  });

  it("真正独立的三个问题一个都不砍", () => {
    render(
      <StatusSummary
        state={state({
          desired_status: "accepting_new_work",
          sync_status: "syncing",
          node_status: "offline",
          operation_status: "upgrade_required",
        })}
      />,
    );
    // 砍掉任何一个都是隐瞒：配置在下发、机器连不上、Agent 版本过旧
    expect(screen.getByText("需要升级 Agent")).toBeInTheDocument();
    expect(screen.getByText("节点离线")).toBeInTheDocument();
    expect(screen.getByText("同步中")).toBeInTheDocument();
  });

  it("最严重的一个领头，其余降为描边样式", () => {
    const { container } = render(
      <StatusSummary state={state({ sync_status: "syncing", node_status: "offline" })} />,
    );
    const badges = [...container.querySelectorAll("div.rounded-md.border")];
    // 节点离线（danger）在前且实心，同步中（info）在后且描边
    expect(badges[0]).toHaveTextContent("节点离线");
    expect(badges[0].className).not.toContain("text-muted-foreground");
    expect(badges[1]).toHaveTextContent("同步中");
    expect(badges[1].className).toContain("text-muted-foreground");
  });
});

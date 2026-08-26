import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ActionGuard } from "@/components/shared/action-guard";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ResourceState } from "@/lib/api/types";

type Guarded = Pick<ResourceState, "allowed_actions" | "blocked_reasons">;

const allowed: Guarded = { allowed_actions: ["create_forward"], blocked_reasons: [] };
const blocked: Guarded = { allowed_actions: [], blocked_reasons: ["line_node_offline"] };

function renderGuard(resource: Guarded | null, onClick = vi.fn()) {
  return render(
    <TooltipProvider delayDuration={0}>
      <ActionGuard resource={resource} action="create_forward">
        <Button onClick={onClick}>新建转发</Button>
      </ActionGuard>
    </TooltipProvider>,
  );
}

describe("ActionGuard", () => {
  it("后端允许时按钮可用，且不产生多余的 tab 停靠点", async () => {
    const onClick = vi.fn();
    const { container } = renderGuard(allowed, onClick);

    const button = screen.getByRole("button", { name: "新建转发" });
    expect(button).toBeEnabled();
    expect(container.querySelector('span[tabindex="0"]')).toBeNull();

    await userEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("被阻止时禁用按钮，并把原因挂到 aria-describedby 上", () => {
    const { container } = renderGuard(blocked);

    const button = screen.getByRole("button", { name: "新建转发" });
    expect(button).toBeDisabled();
    // 关键：禁用按钮自己吃不到指针事件，所以包裹层必须可聚焦、可悬停
    expect(container.querySelector('span[tabindex="0"]')).not.toBeNull();
    expect(button.getAttribute("aria-describedby")).toBeTruthy();
  });

  /*
   * 这条是本次修复的核心回归护栏。
   * 旧写法是给禁用按钮加 title，而 Button 带着 disabled:pointer-events-none，
   * 浏览器不会触发 hover，原生 tooltip 永远弹不出来——后端算好的 blocked_reasons
   * 一个字都到不了用户眼前。
   */
  it("被阻止时，悬停包裹层能读到后端给出的具体原因", async () => {
    const user = userEvent.setup();
    const { container } = renderGuard(blocked);

    const wrapper = container.querySelector('span[tabindex="0"]')!;
    await user.hover(wrapper);

    await waitFor(() => {
      expect(screen.getByText(/这条线路要用的机器离线了/)).toBeInTheDocument();
    });
  });

  it("被阻止时，键盘聚焦同样能读到原因", async () => {
    const user = userEvent.setup();
    renderGuard(blocked);

    await user.tab();
    await waitFor(() => {
      expect(screen.getByText(/这条线路要用的机器离线了/)).toBeInTheDocument();
    });
  });

  it("状态尚未返回时按不可用处理，并说明正在读取", async () => {
    const user = userEvent.setup();
    const { container } = renderGuard(null);

    expect(screen.getByRole("button", { name: "新建转发" })).toBeDisabled();
    await user.hover(container.querySelector('span[tabindex="0"]')!);
    await waitFor(() => {
      expect(screen.getByText(/正在读取状态/)).toBeInTheDocument();
    });
  });

  it("允许状态变化时按钮节点保持同一个，不会被卸载重建", () => {
    const { container, rerender } = render(
      <TooltipProvider delayDuration={0}>
        <ActionGuard resource={blocked} action="create_forward">
          <Button>新建转发</Button>
        </ActionGuard>
      </TooltipProvider>,
    );
    const before = screen.getByRole("button", { name: "新建转发" });
    expect(before).toBeDisabled();

    rerender(
      <TooltipProvider delayDuration={0}>
        <ActionGuard resource={allowed} action="create_forward">
          <Button>新建转发</Button>
        </ActionGuard>
      </TooltipProvider>,
    );

    // 同一个 DOM 节点被就地启用；否则外部持有的引用会指向已经脱离文档的旧节点
    expect(screen.getByRole("button", { name: "新建转发" })).toBe(before);
    expect(before).toBeEnabled();
    expect(container.querySelector('span[tabindex="0"]')).toBeNull();
  });
});

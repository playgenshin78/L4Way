import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";

import { Breadcrumb } from "@/components/shared/breadcrumb";
import { crumbsForPath } from "@/components/layout/nav-config";

describe("面包屑", () => {
  it("一级页面只有当前位置，不产生多余链接", () => {
    expect(crumbsForPath("/forwards")).toEqual([{ label: "转发" }]);
  });

  it("深层页面的第一段是可点的返回路径", () => {
    // 修复前 /tenants/:id 没有任何返回入口，只能靠侧边栏重新进入
    expect(crumbsForPath("/tenants/t-acme")).toEqual([
      { label: "租户", to: "/tenants" },
      { label: "t-acme" },
    ]);
  });

  it("页面提供可读名称时，末段用名称而不是 ID", () => {
    expect(crumbsForPath("/tenants/t-acme", "Acme 游戏加速")).toEqual([
      { label: "租户", to: "/tenants" },
      { label: "Acme 游戏加速" },
    ]);
  });

  it("未知路径退回控制台，不会渲染成空", () => {
    expect(crumbsForPath("/")).toEqual([{ label: "控制台" }]);
  });

  it("渲染时只有非末段是链接，末段标记为当前页", () => {
    render(
      <MemoryRouter>
        <Breadcrumb items={crumbsForPath("/tenants/t-acme", "Acme 游戏加速")} />
      </MemoryRouter>,
    );

    expect(screen.getByRole("link", { name: "租户" })).toHaveAttribute("href", "/tenants");
    expect(screen.getByText("Acme 游戏加速")).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("link", { name: "Acme 游戏加速" })).not.toBeInTheDocument();
  });
});

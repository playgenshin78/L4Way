import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import { beforeEach, describe, expect, it } from "vitest";

import { TenantsPage } from "@/features/tenants/tenants-page";
import { loginAs, renderApp, resetTestState } from "@/test/utils";

describe("租户列表交互", () => {
  beforeEach(resetTestState);

  /*
   * 之前点行会先弹一个抽屉，而抽屉里唯一可做的事是「管理租户设置」——
   * 也就是再点一次才到详情页。和节点列表对齐：点行就是打开详情。
   */
  it("点击租户行直接进入该租户的详情页", async () => {
    await loginAs("owner");
    const user = userEvent.setup();
    renderApp(
      <Routes>
        <Route path="/" element={<TenantsPage />} />
        <Route path="/tenants/:id" element={<p>租户详情占位</p>} />
      </Routes>,
    );

    await user.click(await screen.findByRole("row", { name: "查看租户 Acme 游戏加速" }));

    expect(await screen.findByText("租户详情占位")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("状态用圆点加文字表示，不再是一枚色块徽章", async () => {
    await loginAs("owner");
    renderApp(<TenantsPage />);

    const row = await screen.findByRole("row", { name: "查看租户 Acme 游戏加速" });
    expect(row).toHaveTextContent("正常");
  });
});

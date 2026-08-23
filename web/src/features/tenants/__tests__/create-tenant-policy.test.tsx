import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";

import { CreateTenantDialog } from "@/features/tenants/create-tenant-dialog";
import { loginAs, renderApp, resetTestState } from "@/test/utils";

describe("创建租户的目标地址限制", () => {
  beforeEach(resetTestState);

  async function fillRequiredFields(user: ReturnType<typeof userEvent.setup>) {
    await user.type(screen.getByLabelText("登录用户名"), "newuser");
    await user.type(screen.getByLabelText("显示名称"), "新租户");
    await user.type(screen.getByLabelText("初始密码"), "a-secure-initial-password");
  }

  it("默认不填写网段时允许创建租户", async () => {
    await loginAs("owner");
    const user = userEvent.setup();
    renderApp(<CreateTenantDialog open onOpenChange={() => undefined} />);

    await fillRequiredFields(user);
    await user.click(screen.getByRole("button", { name: "创建租户" }));

    await waitFor(() => expect(screen.getByLabelText("登录用户名")).toHaveValue(""));
  });

  it("创建时不再要求填写目标网段，限制在租户详情中统一管理", async () => {
    await loginAs("owner");
    renderApp(<CreateTenantDialog open onOpenChange={() => undefined} />);

    expect(screen.queryByLabelText("允许的目标网段")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("禁止的目标网段")).not.toBeInTheDocument();
    expect(screen.getByText(/新租户默认只能访问公网目标，内网权限可在租户详情中开启/)).toBeInTheDocument();
  });
});

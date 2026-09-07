import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it } from "vitest";
import { ForwardsPage } from "../forwards-page";
import { getForward, setForwardEnabled } from "@/lib/api/forwards";
import { loginAs, renderApp, resetTestState } from "@/test/utils";

beforeEach(resetTestState);
it("打开的转发详情跟随真实查询刷新，不保留点击时的快照", async () => {
  await loginAs("alice");
  const { queryClient } = renderApp(<ForwardsPage />);
  const button = (await screen.findAllByRole("button", { name: /查看转发 .* 详情/ }))[0];
  const id = button.getAttribute("aria-label")!.split(" ")[1];
  await userEvent.setup().click(button);
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByText("运行中")).toBeInTheDocument();
  const forward = await getForward(id);
  await act(async () => {
    await setForwardEnabled(id, false, forward.resource_version);
    await queryClient.invalidateQueries({ queryKey: ["forwards"] });
  });
  expect(await within(dialog).findByText("已暂停")).toBeInTheDocument();
  expect(within(dialog).queryByText("运行中")).not.toBeInTheDocument();
});

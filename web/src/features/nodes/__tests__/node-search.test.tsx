import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it } from "vitest";
import { NodesPage } from "../nodes-page";
import { nodes } from "@/lib/api/mock/db";
import { loginAs, renderApp, resetTestState } from "@/test/utils";

beforeEach(resetTestState);
it("首屏搜索可以找到后续页节点，清空搜索后恢复分页", async () => {
  await loginAs("owner");
  for (let index = 0; index < 14; index++) nodes.push({ ...structuredClone(nodes[0]), id: `extra-${index}` });
  renderApp(<NodesPage />);
  await screen.findByRole("link", { name: "fra-01" });
  expect(screen.queryByRole("link", { name: "extra-13" })).not.toBeInTheDocument();
  const user = userEvent.setup();
  await user.type(screen.getByRole("textbox", { name: "搜索节点" }), "extra-13");
  expect(await screen.findByRole("link", { name: "extra-13" })).toBeInTheDocument();
  await user.clear(screen.getByRole("textbox", { name: "搜索节点" }));
  expect(await screen.findByRole("button", { name: "下一页" })).toBeEnabled();
});

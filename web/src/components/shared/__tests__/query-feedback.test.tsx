import { useQuery } from "@tanstack/react-query";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { List } from "lucide-react";
import { describe, expect, it, vi } from "vitest";
import { DataTable } from "../data-table";
import { DataTablePagination } from "../data-table-pagination";
import { ApiError } from "@/lib/api/client";
import { renderApp } from "@/test/utils";

describe("列表刷新反馈", () => {
  it("后台读取失败仍保留已读行，明确告知过期并能重试恢复", async () => {
    const read = vi.fn().mockResolvedValueOnce(["现有转发"]).mockRejectedValueOnce(new ApiError(503, "unavailable", "Controller 暂时不可用")).mockResolvedValue(["更新后的转发"]);
    function ListPage() {
      const query = useQuery({ queryKey: ["feedback-test"], queryFn: read });
      return <DataTable query={query} isEmpty={!query.data?.length} empty={{ icon: List, title: "空" }}>{query.data?.map((row: string) => <p key={row}>{row}</p>)}</DataTable>;
    }
    renderApp(<ListPage />);
    const user = userEvent.setup();
    expect(await screen.findByText("现有转发")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "刷新当前数据" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("正在显示上次读取的数据");
    expect(screen.getByText("现有转发")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Controller 暂时不可用");
    await user.click(screen.getByRole("button", { name: "刷新当前数据" }));
    expect(await screen.findByText("更新后的转发")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("最后一行消失时保留返回上一页的入口", async () => {
    const change = vi.fn();
    renderApp(<DataTable query={{ isPending: false, isError: false, error: null, refetch: vi.fn(), dataUpdatedAt: Date.now() }} isEmpty empty={{ icon: List, title: "没有匹配记录" }} pagination={<DataTablePagination page={2} pageSize={10} total={10} onPageChange={change} />}>{null}</DataTable>);
    expect(screen.getByText(/当前页已无记录/)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "上一页" }));
    expect(change).toHaveBeenCalledWith(1);
  });
});

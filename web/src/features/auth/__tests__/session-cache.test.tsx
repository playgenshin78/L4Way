import { QueryClient, useQueryClient } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AppProviders } from "@/App";
import { useLogin } from "../hooks";
import { __setFetcherForTest, request } from "@/lib/api/client";
import { resetTestState } from "@/test/utils";

describe("会话切换隔离", () => {
  beforeEach(resetTestState);
  afterEach(() => __setFetcherForTest(null));

  it("真实请求返回 401 后清除业务缓存，旧请求晚到也不能覆盖新账号", async () => {
    let client: QueryClient;
    function Harness() {
      client = useQueryClient();
      const login = useLogin();
      return <button onClick={() => login.mutate({ username: "alice", password: "alice123" })}>登录租户</button>;
    }
    render(<AppProviders><Harness /></AppProviders>);
    let completeOld!: (value: string) => void;
    act(() => client!.setQueryData(["forwards", "list"], "管理员数据"));
    const oldRequest = client!.fetchQuery({ queryKey: ["usage", 30], queryFn: () => new Promise<string>((resolve) => { completeOld = resolve; }) }).catch(() => undefined);
    __setFetcherForTest(async () => new Response(JSON.stringify({ error: { code: "unauthenticated" } }), { status: 401 }));
    await act(async () => { await expect(request("/forwards")).rejects.toMatchObject({ status: 401 }); });
    expect(client!.getQueryData(["forwards", "list"])).toBeUndefined();
    expect(client!.getQueryData(["auth", "me"])).toBeNull();
    __setFetcherForTest(null);
    // 登录成功也必须清理在登录页期间遗留的业务缓存。
    client!.setQueryData(["nodes", "options"], "旧节点");
    await userEvent.setup().click(screen.getByRole("button", { name: "登录租户" }));
    await waitFor(() => expect(client!.getQueryData<{ account: { username: string } }>(["auth", "me"])?.account.username).toBe("alice"));
    expect(client!.getQueryData(["nodes", "options"])).toBeUndefined();
    await act(async () => { completeOld("管理员流量"); await oldRequest; });
    expect(client!.getQueryData(["usage", 30])).toBeUndefined();
  });
});

import type { QueryClient } from "@tanstack/react-query";

/** 401 与重新登录也会切换身份；只清主动退出会让下一账号看到旧业务缓存。 */
export function clearSessionData(client: QueryClient) {
  // 销毁旧业务查询会取消它们；即使 fetch 不接收 signal，晚到结果也不能重新入缓存。
  client.removeQueries({ predicate: (query) => query.queryKey[0] !== "auth" });
  void client.cancelQueries({ queryKey: ["auth", "me"] });
}

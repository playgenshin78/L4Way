import { describe, expect, it } from "vitest";

import { friendlyApiMessage } from "@/lib/api/client";

/**
 * 后端算出来的具体原因不能被界面盖掉。
 *
 * 踩过的坑：管理员给租户建转发，界面报「当前账号没有执行此操作的权限」。
 * 管理员是权限最高的那个，这句话把人直接引向死胡同——去翻角色、翻授权，
 * 什么也翻不出来。而后端其实回的是「当前账号未获准访问内网目标」，
 * 一句话就能定位。
 *
 * 原因是消息解析先查前端的错误码映射表，查到了就直接返回，后端那句
 * 更具体的说明排在它后面，永远轮不到。所有返回 forbidden 的地方都被这
 * 一句盖住了。
 *
 * 现在的规则：后端给了中文说明就用后端的，映射表只作兜底。
 */
function messageFor(status: number, code: string, message?: string) {
  return friendlyApiMessage(code, message, status);
}

describe("接口错误文案", () => {
  it("后端给了具体中文原因时，一律以后端为准", () => {
    // 这些都曾经被显示成一句笼统的「当前账号没有执行此操作的权限」
    const specifics = [
      "这条线路未分配给当前租户，请选择其他线路",
      "这条线路暂不允许创建新转发，请选择其他线路",
      "当前账号未获准访问内网目标",
      "目标地址位于禁止网段内",
      "该租户账号已被禁用，请先在租户页恢复后再操作",
    ];
    for (const specific of specifics) {
      expect(messageFor(403, "forbidden", specific)).toBe(specific);
    }
  });

  it("后端只给了错误码时才回落到通用文案", () => {
    expect(messageFor(403, "forbidden", undefined)).toBe("当前账号没有执行此操作的权限");
    expect(messageFor(401, "unauthenticated", "")).toBe("登录已过期，请重新登录");
  });

  it("后端给的是英文时也回落，避免把内部措辞塞给用户", () => {
    expect(messageFor(403, "forbidden", "tenant is disabled or expired")).toBe(
      "当前账号没有执行此操作的权限",
    );
  });

  it("没有错误码也没有说明时给出可诊断的兜底", () => {
    expect(messageFor(500, "internal_error", undefined)).toBe("操作暂时无法完成，请稍后重试");
    expect(messageFor(418, "", undefined)).toContain("418");
  });
});

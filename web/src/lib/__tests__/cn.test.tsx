import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * tailwind-merge 只认识它内置的字号名。我们的字号刻度（text-body-sm 之类）
 * 如果没报备，它会当成文字颜色，把同一条 class 串里真正的颜色顶掉——
 * 症状是主按钮蓝底配深字，对比度 4.16:1，而源码里明明写着白字。
 */
describe("cn 与自定义字号刻度", () => {
  it("字号和颜色可以共存，不互相吞掉", () => {
    const out = cn("text-primary-foreground", "text-body-sm");
    expect(out).toContain("text-primary-foreground");
    expect(out).toContain("text-body-sm");
  });

  it("同组字号仍然后者覆盖前者", () => {
    expect(cn("text-body", "text-title")).toBe("text-title");
  });

  it("小号主按钮保留白色前景", () => {
    render(<Button size="sm">30 天</Button>);
    expect(screen.getByRole("button", { name: "30 天" })).toHaveClass("text-primary-foreground");
  });
});

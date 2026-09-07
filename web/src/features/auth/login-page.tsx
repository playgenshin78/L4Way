import { zodResolver } from "@hookform/resolvers/zod";
import { CheckCircle2, Network, ShieldCheck } from "lucide-react";
import { useEffect, useRef } from "react";
import { useForm } from "react-hook-form";
import { useLocation, useNavigate } from "react-router";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/shared/password-input";
import { navForRole } from "@/components/layout/nav-config";
import { ApiError } from "@/lib/api/client";
import { useLogin, useMe } from "./hooks";

const loginSchema = z.object({ username: z.string().trim().min(1, "请输入用户名"), password: z.string().min(1, "请输入密码") });
type LoginValues = z.infer<typeof loginSchema>;

function homeForRole(role: "owner" | "tenant"): string {
  return role === "owner" ? "/overview" : "/forwards";
}

function returnAfterLogin(role: "owner" | "tenant", from?: string): string {
  const path = from?.split(/[?#]/)[0];
  // 身份切换后，管理员原先打开的页面未必属于当前租户；复用导航的角色范围。
  const allowed = path && (path === "/account" || navForRole(role).some((item) => path === item.to || path.startsWith(`${item.to}/`)));
  return allowed && from ? from : homeForRole(role);
}

export function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { data } = useMe();
  const login = useLogin();
  const errorRef = useRef<HTMLParagraphElement>(null);
  const from = (location.state as { from?: string } | null)?.from;
  const form = useForm<LoginValues>({ resolver: zodResolver(loginSchema), defaultValues: { username: "", password: "" } });

  useEffect(() => {
    if (data?.account) navigate(returnAfterLogin(data.account.role, from), { replace: true });
  }, [data, navigate, from]);
  useEffect(() => {
    if (login.isError) errorRef.current?.focus();
  }, [login.isError]);

  async function onSubmit(values: LoginValues) {
    try {
      const response = await login.mutateAsync(values);
      navigate(returnAfterLogin(response.account.role, from), { replace: true });
    } catch {
      // The accessible inline error below owns the feedback.
    }
  }

  const errorMessage = login.error instanceof ApiError ? login.error.message : login.isError ? "服务不可用，请稍后重试" : null;

  return (
    <main className="login-backdrop min-h-screen px-4 py-8 sm:px-6 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(24rem,0.72fr)] lg:items-stretch lg:gap-10 lg:px-10 lg:py-10">
      {/*
       * 只保留一个 logo、一句标题、一句说明。
       * 原来这里有两个 logo（角标 + 大图），"L4Way" 出现四次，
       * 节点/线路/转发被复述三遍——信息量没增加，只是把同一件事说了三次。
       */}
      {/*
       * 标语和三条要点是一段话，所以贴在一起、整块垂直居中。
       * 原来要点被 justify-between 顶到面板底部，中间空出五百多像素，
       * 而那片空白不表示任何东西。三条要点也不再各自装进一个框——
       * 一行一句话用不着一个盒子。
       */}
      <section className="mx-auto hidden w-full max-w-3xl flex-col justify-center rounded-2xl border bg-card/70 p-10 shadow-hairline backdrop-blur lg:flex" aria-label="L4Way 简介">
        <div className="max-w-xl">
          <div className="flex items-center gap-3">
            <img src="/logo-64.png" width={40} height={40} alt="" aria-hidden className="size-10 select-none" draggable={false} />
            <span className="text-heading font-semibold tracking-tight">L4Way</span>
          </div>
          {/* 这是标语不是页面标题——页面的 h1 是右边的「登录 L4Way」，一页只能有一个 */}
          <p className="mt-section text-display text-[2.25rem]">把端口转发管明白。</p>
          <p className="mt-5 text-body text-muted-foreground">
            自托管的四层转发平台。机器、线路和转发各自分开管理，改动是否真的生效，界面上看得到。
          </p>
          <ul className="mt-section flex flex-col gap-field">
            {[
              { icon: Network, detail: "用户连的地址和机器监听的地址互不影响" },
              { icon: CheckCircle2, detail: "机器确认之后才算生效" },
              { icon: ShieldCheck, detail: "跑在你自己的机器上" },
            ].map((item) => (
              <li key={item.detail} className="flex items-center gap-3 text-body">
                <item.icon className="size-4 shrink-0 text-primary" aria-hidden />
                {item.detail}
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="mx-auto flex min-h-[calc(100vh-4rem)] w-full max-w-md items-center justify-center lg:min-h-0" aria-labelledby="login-title">
        <div className="w-full">
          <div className="mb-7 flex flex-col items-center text-center lg:items-start lg:text-left">
            {/* 窄屏没有左侧面板，这里才需要出现 logo */}
            <img src="/logo-64.png" width={56} height={56} alt="" aria-hidden className="mb-3 size-14 select-none lg:hidden" draggable={false} />
            <h1 id="login-title" className="text-title text-[1.5rem]">登录 L4Way</h1>
            <p className="mt-2 text-body-sm text-muted-foreground">管理员和租户都从这里进入。</p>
          </div>

          <Card className="shadow-overlay">
            <CardHeader className="pb-4"><CardTitle>账号登录</CardTitle><CardDescription>密码只会发送到你自己部署的这台服务器。</CardDescription></CardHeader>
            <CardContent>
              <Form {...form}>
                <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4" noValidate>
                  {errorMessage ? <p ref={errorRef} tabIndex={-1} role="alert" className="form-error focus-visible:outline-none">{errorMessage}</p> : null}
                  <FormField control={form.control} name="username" render={({ field }) => <FormItem><FormLabel>用户名</FormLabel><FormControl><Input autoComplete="username" autoFocus placeholder="输入用户名" aria-invalid={Boolean(form.formState.errors.username)} {...field} /></FormControl><FormMessage /></FormItem>} />
                  <FormField control={form.control} name="password" render={({ field }) => <FormItem><FormLabel>密码</FormLabel><FormControl><PasswordInput autoComplete="current-password" placeholder="输入密码" aria-invalid={Boolean(form.formState.errors.password)} {...field} /></FormControl><FormMessage /></FormItem>} />
                  <Button type="submit" className="w-full" disabled={login.isPending} aria-busy={login.isPending}>{login.isPending ? "正在登录…" : "登录"}</Button>
                </form>
              </Form>
            </CardContent>
          </Card>
          <p className="mt-4 text-center text-body-sm text-muted-foreground lg:text-left">连续输错多次会暂时锁定登录，稍后再试即可。</p>
        </div>
      </section>
    </main>
  );
}

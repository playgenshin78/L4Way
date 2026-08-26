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
import { ApiError } from "@/lib/api/client";
import { useLogin, useMe } from "./hooks";

const loginSchema = z.object({ username: z.string().trim().min(1, "请输入用户名"), password: z.string().min(1, "请输入密码") });
type LoginValues = z.infer<typeof loginSchema>;

function homeForRole(role: "owner" | "tenant"): string {
  return role === "owner" ? "/overview" : "/forwards";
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
    if (data?.account) navigate(from ?? homeForRole(data.account.role), { replace: true });
  }, [data, navigate, from]);
  useEffect(() => {
    if (login.isError) errorRef.current?.focus();
  }, [login.isError]);

  async function onSubmit(values: LoginValues) {
    try {
      const response = await login.mutateAsync(values);
      navigate(from ?? homeForRole(response.account.role), { replace: true });
    } catch {
      // The accessible inline error below owns the feedback.
    }
  }

  const errorMessage = login.error instanceof ApiError ? login.error.message : login.isError ? "服务不可用，请稍后重试" : null;

  return (
    <main className="login-backdrop min-h-screen px-4 py-8 sm:px-6 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(24rem,0.72fr)] lg:items-stretch lg:gap-10 lg:px-10 lg:py-10">
      <section className="mx-auto hidden w-full max-w-3xl flex-col justify-between rounded-2xl border bg-card/70 p-10 shadow-hairline backdrop-blur lg:flex" aria-label="L4Way 产品简介">
        <div>
          <div className="flex items-center gap-3">
            <img src="/logo-64.png" width={40} height={40} alt="" aria-hidden className="size-10 shrink-0 select-none" draggable={false} />
            <div><p className="text-heading text-[1.125rem]">L4Way</p><p className="text-body-sm text-muted-foreground">自托管四层转发平台</p></div>
          </div>
          <div className="mt-14 max-w-xl">
            {/* 大图放在标题上方：这里原本是一段纯空白，正好是 logo 唯一能真正“看清”的位置 */}
            <img
              src="/logo-256.png"
              width={128}
              height={128}
              alt=""
              aria-hidden
              className="mb-6 size-32 select-none drop-shadow-sm"
              draggable={false}
            />
            <p className="text-body-sm font-medium text-primary">控制机器、入口资源与业务规则</p>
            <h1 className="mt-3 text-display text-[2.25rem]">清楚管理从节点到转发的每一步。</h1>
            <p className="mt-5 max-w-lg text-body text-muted-foreground">L4Way 将节点、线路与转发明确分层，让公网访问地址、节点本机绑定和后台同步状态保持可信。</p>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          {[{ icon: Network, label: "地址明确", detail: "访问与绑定分离" }, { icon: CheckCircle2, label: "状态可信", detail: "节点确认后完成" }, { icon: ShieldCheck, label: "自托管", detail: "配置由你掌控" }].map((item) => <div key={item.label} className="rounded-xl border bg-background/60 p-4"><item.icon className="size-4 text-primary" aria-hidden /><p className="mt-3 text-body-sm font-medium">{item.label}</p><p className="mt-1 text-body-sm text-muted-foreground">{item.detail}</p></div>)}
        </div>
      </section>

      <section className="mx-auto flex min-h-[calc(100vh-4rem)] w-full max-w-md items-center justify-center lg:min-h-0" aria-labelledby="login-title">
        <div className="w-full">
          <div className="mb-7 flex flex-col items-center text-center lg:items-start lg:text-left">
            <img src="/logo-64.png" width={56} height={56} alt="" aria-hidden className="mb-3 size-14 select-none lg:hidden" draggable={false} />
            <p className="text-body-sm font-medium text-primary">L4Way 控制台</p>
            <h1 id="login-title" className="mt-1 text-title text-[1.5rem]">欢迎回来</h1>
            <p className="mt-2 text-body-sm text-muted-foreground">使用 Owner 或租户账号继续管理转发。</p>
          </div>

          <Card className="shadow-overlay">
            <CardHeader className="pb-4"><CardTitle>账号登录</CardTitle><CardDescription>凭据只会发送到当前 L4Way Controller。</CardDescription></CardHeader>
            <CardContent>
              <Form {...form}>
                <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4" noValidate>
                  {errorMessage ? <p ref={errorRef} tabIndex={-1} role="alert" className="form-error focus-visible:outline-none">{errorMessage}</p> : null}
                  <FormField control={form.control} name="username" render={({ field }) => <FormItem><FormLabel>用户名</FormLabel><FormControl><Input autoComplete="username" autoFocus placeholder="输入用户名" aria-invalid={Boolean(form.formState.errors.username)} {...field} /></FormControl><FormMessage /></FormItem>} />
                  <FormField control={form.control} name="password" render={({ field }) => <FormItem><FormLabel>密码</FormLabel><FormControl><Input type="password" autoComplete="current-password" placeholder="输入密码" aria-invalid={Boolean(form.formState.errors.password)} {...field} /></FormControl><FormMessage /></FormItem>} />
                  <Button type="submit" className="w-full" disabled={login.isPending} aria-busy={login.isPending}>{login.isPending ? "正在登录…" : "登录"}</Button>
                </form>
              </Form>
            </CardContent>
          </Card>
          <p className="mt-4 text-center text-body-sm text-muted-foreground lg:text-left">多次输错密码会触发临时登录保护。</p>
        </div>
      </section>
    </main>
  );
}

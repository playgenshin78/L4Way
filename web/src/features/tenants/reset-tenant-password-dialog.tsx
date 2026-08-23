import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { ApiError } from "@/lib/api/client";
import type { Tenant } from "@/lib/api/types";
import { useResetTenantPassword } from "./hooks";

const schema = z
  .object({
    password: z.string().min(12, "新密码至少需要 12 位"),
    confirmation: z.string(),
  })
  .refine((value) => value.password === value.confirmation, {
    message: "两次输入的密码不一致",
    path: ["confirmation"],
  });

type Values = z.infer<typeof schema>;

export function ResetTenantPasswordDialog({
  tenant,
  open,
  onOpenChange,
}: {
  tenant: Tenant;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const resetPassword = useResetTenantPassword(tenant.id);
  const [serverError, setServerError] = useState<string | null>(null);
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { password: "", confirmation: "" },
  });

  function close() {
    setServerError(null);
    form.reset();
    onOpenChange(false);
  }

  async function submit(values: Values) {
    setServerError(null);
    try {
      await resetPassword.mutateAsync({ password: values.password });
      close();
    } catch (error) {
      setServerError(error instanceof ApiError ? error.message : "重置密码失败，请稍后重试");
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>重置 {tenant.display_name} 的登录密码</DialogTitle>
          <DialogDescription>新密码将立即生效。请仅通过安全渠道发送给租户；此处不会再次显示该密码。</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form className="space-y-4" onSubmit={form.handleSubmit(submit)} noValidate>
            {serverError ? <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">{serverError}</p> : null}
            <FormField
              control={form.control}
              name="password"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>新密码</FormLabel>
                  <FormControl>
                    <Input type="password" autoComplete="new-password" placeholder="至少 12 位" {...field} />
                  </FormControl>
                  <FormDescription>不会使管理员当前会话失效。</FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="confirmation"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>确认新密码</FormLabel>
                  <FormControl>
                    <Input type="password" autoComplete="new-password" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={close} disabled={resetPassword.isPending}>取消</Button>
              <Button type="submit" disabled={resetPassword.isPending}>{resetPassword.isPending ? "重置中…" : "确认重置"}</Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

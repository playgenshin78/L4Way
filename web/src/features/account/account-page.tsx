import { useState } from "react";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { KeyRound, UserRound } from "lucide-react";
import { toast } from "sonner";

import { PageBody } from "@/components/shared/layout";
import { PageHeader } from "@/components/shared/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PasswordInput } from "@/components/shared/password-input";
import { useMe } from "@/features/auth/hooks";
import { changePassword } from "@/lib/api/auth";
import { ApiError, setCsrfToken } from "@/lib/api/client";

export function AccountPage() {
  const { data } = useMe();
  const account = data?.account;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (!currentPassword) {
      setError("请输入当前密码");
      return;
    }
    if (newPassword.length < 12) {
      setError("新密码至少需要 12 位");
      return;
    }
    if (newPassword !== confirmation) {
      setError("两次输入的新密码不一致");
      return;
    }
    setSubmitting(true);
    try {
      await changePassword({ current_password: currentPassword, new_password: newPassword });
      setCsrfToken("");
      queryClient.clear();
      toast.success("密码已更新，请使用新密码重新登录");
      navigate("/login", { replace: true });
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : "修改密码失败，请稍后重试");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <PageBody>
      <PageHeader title="账号" />
      <Card className="max-w-xl">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <UserRound className="size-4 text-primary" aria-hidden />账号信息
          </CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="space-y-3 text-body">
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">名称</dt>
              <dd>{account?.display_name ?? "—"}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">用户名</dt>
              <dd>@{account?.username ?? "—"}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">账号类型</dt>
              <dd>{account?.role === "owner" ? "管理员" : "租户"}</dd>
            </div>
          </dl>
        </CardContent>
      </Card>
      <Card className="max-w-xl">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <KeyRound className="size-4 text-primary" aria-hidden />修改密码
          </CardTitle>
        </CardHeader>
        <CardContent>
          <form className="space-y-4" onSubmit={submit} noValidate>
            {error ? (
              <p role="alert" className="rounded-lg border border-danger-line bg-danger-surface px-3 py-2 text-body text-danger-ink">
                {error}
              </p>
            ) : null}
            <div className="grid gap-2 text-body-sm font-medium">
              <label htmlFor="current-password">当前密码</label>
              <PasswordInput id="current-password" disabled={submitting} autoComplete="current-password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} required />
            </div>
            <div className="grid gap-2 text-body-sm font-medium">
              <label htmlFor="new-password">新密码</label>
              <PasswordInput id="new-password" disabled={submitting} autoComplete="new-password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} minLength={12} required />
            </div>
            <div className="grid gap-2 text-body-sm font-medium">
              <label htmlFor="confirm-password">确认新密码</label>
              <PasswordInput id="confirm-password" disabled={submitting} autoComplete="new-password" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} minLength={12} required />
            </div>
            <p className="text-body-sm text-muted-foreground">新密码至少 12 位。修改成功后需使用新密码重新登录。</p>
            <Button type="submit" disabled={submitting}>
              {submitting ? "保存中…" : "更新密码"}
            </Button>
          </form>
        </CardContent>
      </Card>
    </PageBody>
  );
}

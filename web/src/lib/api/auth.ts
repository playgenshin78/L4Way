import { request } from "./client";
import type { ChangePasswordRequest, LoginRequest, SessionPayload } from "./types";

function normalizeSession(payload: SessionPayload): SessionPayload {
  return {
    ...payload,
    account: { ...payload.account, tenant_id: payload.account.tenant_id ?? null },
  };
}

export async function login(input: LoginRequest) {
  return normalizeSession(await request<SessionPayload>("/auth/login", {
    method: "POST",
    body: input,
    skipUnauthorizedHandler: true,
  }));
}

export function logout() {
  return request<void>("/auth/logout", { method: "POST", body: {} });
}

export async function me() {
  return normalizeSession(await request<SessionPayload>("/auth/me", { skipUnauthorizedHandler: true }));
}

/** 修改密码后 Controller 会立即使当前会话失效。 */
export function changePassword(input: ChangePasswordRequest) {
  return request<void>("/auth/password", { method: "POST", body: input });
}

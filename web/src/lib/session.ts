import { apiFetch } from "./api";

// M4.1 会话自检：服务端验签后返回 claims（不是前端解 token）。
export interface Me {
  sub: string;
  iat: number;
  exp: number;
  role: "member" | "administrator";
  permissions?: Record<string, string[]>;
}

export function fetchMe(): Promise<Me> {
  return apiFetch<Me & { ok: true }>("/api/admin/auth/me");
}

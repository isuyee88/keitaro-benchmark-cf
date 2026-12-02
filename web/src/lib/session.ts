import { API_INVALID_RESPONSE_CODE, ApiError, apiFetch } from "./api";

// M4.1 会话自检：服务端验签后返回 claims（不是前端解 token）。
export interface Me {
  sub: string;
  iat: number;
  exp: number;
  role: "member" | "administrator";
  permissions?: Record<string, string[]>;
  /** #666 A3 / #680：会话吊销版本（服务端 /me 回传；旧 token 为 undefined）。 */
  token_version?: number;
}

export function fetchMe(): Promise<Me> {
  return apiFetch<Me & { ok: true }>("/api/admin/auth/me");
}

/** #680：静默续期当前会话（受 requireAdmin + 吊销比对保护）；失败抛 ApiError。 */
export async function refreshSession(): Promise<{ token: string; expires_in: number }> {
  const result = await apiFetch<{ ok?: unknown; token?: unknown; expires_in?: unknown }>("/api/admin/auth/refresh", {
    method: "POST",
  });
  const { token, expires_in } = result;
  if (
    result.ok !== true ||
    typeof token !== "string" ||
    !token.trim() ||
    typeof expires_in !== "number" ||
    !Number.isSafeInteger(expires_in) ||
    expires_in <= 0
  ) {
    throw new ApiError("Invalid session renewal response", 200, API_INVALID_RESPONSE_CODE);
  }
  return { token, expires_in };
}

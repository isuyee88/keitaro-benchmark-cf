// auth.ts（web）—— 管理会话令牌存取 + 登录请求。
// 令牌存 localStorage（单管理员控制台；XSS 风险由 CSP/同源静态资源约束兜底）。
const TOKEN_KEY = "admin.token";

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string): void {
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch {
    /* 隐私模式：本次会话内仍可用（内存态由调用方持有） */
  }
}

export function clearToken(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

export function isAuthenticated(): boolean {
  return !!getToken();
}

export interface LoginResponse {
  ok: true;
  token: string;
  token_type: string;
  expires_in: number;
}

export type LoginFailure = "credentials" | "rateLimited" | "invalidRequest" | "network" | "unavailable";

export class LoginError extends Error {
  constructor(readonly reason: LoginFailure) {
    super(reason);
    this.name = "LoginError";
  }
}

/** 成功写入 token；失败仅向界面暴露稳定类别，不透传后端文本。 */
export async function login(username: string, password: string): Promise<LoginResponse> {
  let res: Response;
  try {
    res = await fetch("/api/admin/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ username, password }),
    });
  } catch {
    throw new LoginError("network");
  }
  if (!res.ok) {
    if (res.status === 401) throw new LoginError("credentials");
    if (res.status === 429) throw new LoginError("rateLimited");
    if (res.status === 400) throw new LoginError("invalidRequest");
    throw new LoginError("unavailable");
  }
  let body: Partial<LoginResponse> | null;
  try {
    body = (await res.json()) as Partial<LoginResponse>;
  } catch {
    throw new LoginError("unavailable");
  }
  if (body?.ok !== true || typeof body.token !== "string" || !body.token) {
    throw new LoginError("unavailable");
  }
  setToken(body.token);
  return body as LoginResponse;
}

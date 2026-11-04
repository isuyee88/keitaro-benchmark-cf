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

interface LoginResponse {
  ok: true;
  token: string;
  token_type: string;
  expires_in: number;
}

/** 登录失败抛 Error（message = 后端 error 文案）；成功写入 token。 */
export async function login(username: string, password: string): Promise<LoginResponse> {
  const res = await fetch("/api/admin/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ username, password }),
  });
  let body: (Partial<LoginResponse> & { error?: string }) | null = null;
  try {
    body = (await res.json()) as Partial<LoginResponse> & { error?: string };
  } catch {
    body = null;
  }
  if (!res.ok || !body?.token) {
    throw new Error(body?.error ?? `登录失败（HTTP ${res.status}）`);
  }
  setToken(body.token);
  return body as LoginResponse;
}

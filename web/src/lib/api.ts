import { clearToken, getToken } from "./auth";

// 统一 API 客户端：解析 api-plan §2.1 的统一信封，抛出带 status/code 的 ApiError。
// 鉴权：自动附加 Bearer token；401 时清 token 并跳登录（登录端点自身除外）。
export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

interface ApiEnvelope {
  ok?: boolean;
  status?: number;
  error?: string;
  code?: string;
  [key: string]: unknown;
}

export interface ApiFetchOptions extends RequestInit {
  /** 超时毫秒；默认 15s。 */
  timeoutMs?: number;
}

export async function apiFetch<T>(path: string, options: ApiFetchOptions = {}): Promise<T> {
  const { timeoutMs = 15_000, headers, ...rest } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const token = getToken();

  let res: Response;
  try {
    res = await fetch(path, {
      ...rest,
      headers: {
        accept: "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      signal: controller.signal,
    });
  } catch (e) {
    if (controller.signal.aborted) throw new ApiError(`请求超时（${timeoutMs}ms）`, 0, "timeout");
    throw e;
  } finally {
    clearTimeout(timer);
  }

  const text = await res.text();
  let body: ApiEnvelope | null = null;
  if (text) {
    try {
      body = JSON.parse(text) as ApiEnvelope;
    } catch {
      body = null;
    }
  }

  if (!res.ok || body?.ok === false) {
    // 会话失效：清 token 并回登录页（登录端点自己的 401 不跳转，交给表单显示）。
    // 只豁免登录端点：/api/admin/auth/me 的 401 同样要清 token，否则 Users 等只调 me 的页面会卡在错误态。
    if (res.status === 401 && path !== "/api/admin/auth/login") {
      clearToken();
      if (typeof window !== "undefined" && window.location.pathname !== "/login") {
        const next = encodeURIComponent(window.location.pathname + window.location.search);
        window.location.assign(`/login?next=${next}`);
      }
    }
    throw new ApiError(body?.error ?? `HTTP ${res.status}`, res.status, body?.code);
  }

  return body as T;
}

import { markAdminWrite } from "./admin-fresh-read";
import { clearToken, getToken } from "./auth";
import { loginRedirect } from "./login-return";

// 统一 API 客户端：解析 api-plan §2.1 的统一信封，抛出带 status/code 的 ApiError。
// 鉴权：自动附加 Bearer token；401 时清 token 并跳登录（登录端点自身除外）。
export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  /** 服务端错误信封的原始字段（如 flows 归档 409 的 `referencedBy`）；无信封时为 undefined。 */
  readonly payload?: Record<string, unknown>;

  constructor(message: string, status: number, code?: string, payload?: Record<string, unknown>) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.payload = payload;
  }

  /** 409 等场景附带的引用方 ID 列表（flows 归档保护）；字段缺失或类型不符时返回空数组。 */
  get referencedBy(): string[] {
    const value = this.payload?.referencedBy;
    if (!Array.isArray(value)) return [];
    return value.map((id) => String(id)).filter(Boolean);
  }

  /** 服务端校验信封的字段级问题（#621/E08）：issues 中 path/message 均合法时保留，
      供编辑器把已知路径映射到对应字段；无信封或格式非法时为空数组。message 的拼接契约不变。 */
  get fieldIssues(): ReadonlyArray<{ path: string; message: string }> {
    return validationDetails(this.payload?.issues);
  }
}

interface ApiEnvelope {
  ok?: boolean;
  status?: number;
  error?: string;
  code?: string;
  issues?: unknown;
  [key: string]: unknown;
}

interface ValidationIssue {
  path: string;
  message: string;
}

function validationDetails(value: unknown): ValidationIssue[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((issue): ValidationIssue[] => {
    if (!issue || typeof issue !== "object") return [];
    const { path, message } = issue as Record<string, unknown>;
    if (typeof path !== "string" || !path || typeof message !== "string" || !message) return [];
    return [{ path, message }];
  });
}

export interface ApiFetchOptions extends RequestInit {
  /** 超时毫秒；默认 15s。 */
  timeoutMs?: number;
}

export async function apiFetch<T>(path: string, options: ApiFetchOptions = {}): Promise<T> {
  const { timeoutMs = 15_000, headers, ...rest } = options;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    if (controller.signal.aborted) return;
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const callerSignal = rest.signal;
  const abortFromCaller = () => controller.abort(callerSignal?.reason);
  callerSignal?.addEventListener("abort", abortFromCaller, { once: true });
  if (callerSignal?.aborted) abortFromCaller();
  const token = getToken();

  let res: Response;
  let text: string;
  try {
    const requestHeaders = new Headers(headers);
    requestHeaders.set("accept", requestHeaders.get("accept") ?? "application/json");
    if (token && !requestHeaders.has("authorization")) requestHeaders.set("authorization", `Bearer ${token}`);
    res = await fetch(path, {
      ...rest,
      headers: requestHeaders,
      signal: controller.signal,
    });
    text = await res.text();
  } catch (e) {
    if (timedOut) throw new ApiError(`请求超时（${timeoutMs}ms）`, 0, "timeout");
    throw e;
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener("abort", abortFromCaller);
  }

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
        window.location.assign(loginRedirect(window.location));
      }
    }
    const message = body?.error ?? `HTTP ${res.status}`;
    const details = validationDetails(body?.issues);
    const detailText = details.map(({ path, message: detail }) => `${path}: ${detail}`).join("; ");
    throw new ApiError(detailText ? `${message}: ${detailText}` : message, res.status, body?.code, body ?? undefined);
  }

  const method = (rest.method ?? "GET").toUpperCase();
  if (method !== "GET" && path.startsWith("/api/admin/")) markAdminWrite();

  return body as T;
}

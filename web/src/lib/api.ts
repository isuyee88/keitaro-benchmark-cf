// 统一 API 客户端：解析 api-plan §2.1 的统一信封，抛出带 status/code 的 ApiError。
// 401 钩子预留给鉴权里程碑（届时注入登出/跳转），当前仅抛出。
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

  let res: Response;
  try {
    res = await fetch(path, {
      ...rest,
      headers: { accept: "application/json", ...headers },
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
    throw new ApiError(body?.error ?? `HTTP ${res.status}`, res.status, body?.code);
  }

  return body as T;
}

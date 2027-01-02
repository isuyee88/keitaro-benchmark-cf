import { getD1Bookmark, markAdminWrite, setD1Bookmark } from "./admin-fresh-read";
import { clearToken, getToken } from "./auth";
import { clearSessionExpiry } from "./session-expiry";
import { loginRedirect } from "./login-return";

// 统一 API 客户端：解析 api-plan §2.1 的统一信封，抛出带 status/code 的 ApiError。
// 鉴权：自动附加 Bearer token；普通请求的 401 可清 token 并跳登录。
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
  /** 为 true 时，401 不清 token、不跳登录（用于壳层/可选投影读取）。 */
  skipAuthRedirect?: boolean;
}

/** #619：损坏 2xx 响应的稳定协议错误 code。 */
export const API_INVALID_RESPONSE_CODE = "invalid_response";

/**
 * 核实过的合法无内容 2xx 端点（`METHOD ${path 无查询}`）。2026-11-29 盘点：
 * 管理 JSON 面（列表/详情/写/删除/archive/branding/exports/users/runtime 投影）全部返回
 * `{ok:true,...}` 信封；CSV 下载走 `c.body(bytes, text/csv)` 原生传输不经 apiFetch。
 * 当前无合法空响应端点。未来新增合法空体端点必须先在服务端核对并在此登记，
 * 防止把损坏的 2xx（HTML/坏 JSON/空/null/标量）误当成功。
 */
const LEGAL_EMPTY_2XX: ReadonlySet<string> = new Set();

function invalidResponseError(path: string, status: number): ApiError {
  return new ApiError(`Invalid JSON API response from ${path}`, status, API_INVALID_RESPONSE_CODE);
}

function isD1SessionPath(path: string): boolean {
  return (
    path.startsWith("/api/admin/") ||
    path.startsWith("/api/report") ||
    path.startsWith("/api/dashboard") ||
    path.startsWith("/api/stats") ||
    path.startsWith("/api/attribution")
  );
}

async function fetchWithDeadline<T>(
  path: string,
  options: ApiFetchOptions,
  consume: (res: Response) => Promise<T>,
): Promise<T> {
  const { timeoutMs = 15_000, headers, skipAuthRedirect: _skip, ...rest } = options;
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
  const usesD1Session = isD1SessionPath(path);
  try {
    const requestHeaders = new Headers(headers);
    if (token && !requestHeaders.has("authorization")) requestHeaders.set("authorization", `Bearer ${token}`);
    const bookmark = usesD1Session ? getD1Bookmark() : null;
    if (bookmark && !requestHeaders.has("x-d1-bookmark")) requestHeaders.set("x-d1-bookmark", bookmark);
    const res = await fetch(path, {
      ...rest,
      headers: requestHeaders,
      signal: controller.signal,
    });
    if (usesD1Session) setD1Bookmark(res.headers.get("x-d1-bookmark"));
    return await consume(res);
  } catch (e) {
    if (timedOut) throw new ApiError(`请求超时（${timeoutMs}ms）`, 0, "timeout");
    throw e;
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener("abort", abortFromCaller);
  }
}

/**
 * 底层统一 HTTP 请求入口（Bearer token + D1 bookmark + 超时熔断 + 调用方取消信号）。
 * 适用于 CSV/HTML 流式下载等非 JSON 信封端点；JSON 端点请使用 `apiFetch`。
 */
export async function apiFetchRaw(path: string, options: ApiFetchOptions = {}): Promise<Response> {
  return fetchWithDeadline(path, options, async (res) => res);
}

export async function apiFetch<T>(path: string, options: ApiFetchOptions = {}): Promise<T> {
  const { headers, skipAuthRedirect = false, ...rest } = options;
  const token = getToken();
  const requestHeaders = new Headers(headers);
  if (!requestHeaders.has("accept")) requestHeaders.set("accept", "application/json");
  const { res, text } = await fetchWithDeadline(path, { ...rest, headers: requestHeaders }, async (response) => ({
    res: response,
    text: await response.text(),
  }));

  const method = (rest.method ?? "GET").toUpperCase();

  // #619：可区分「合法空体」与「坏 JSON」；信封只在解析为普通对象时读取。
  let parsed: unknown = null;
  let parseFailed = false;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parseFailed = true;
    }
  }
  const envelope =
    parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as ApiEnvelope) : undefined;

  if (!res.ok || envelope?.ok === false) {
    const authAction = path === "/api/admin/auth/login" || path === "/api/admin/auth/refresh";
    if (res.status === 401 && !authAction && !skipAuthRedirect) {
      // 会话失效：仅当前会话发起的 401 才清 token 并回登录页。
      // #619/#614：旧请求（发起后令牌已被更换）的 401 不得清掉新会话或触发当前页跳转——
      // 同一文档下旧 writer 的 me 401 不再把已登录 reader 踢回 login；login 自身 401 仍不跳。
      // 当前会话真实 401 的既有清 token/跳转行为保持不变（guard 只在 token 已更换时静默）。
      if (token === getToken()) {
        clearToken();
        clearSessionExpiry();
        if (typeof window !== "undefined" && window.location.pathname !== "/login") {
          window.location.assign(loginRedirect(window.location));
        }
      }
    }
    const message = envelope?.error ?? `HTTP ${res.status}`;
    const details = validationDetails(envelope?.issues);
    const detailText = details.map(({ path, message: detail }) => `${path}: ${detail}`).join("; ");
    throw new ApiError(
      detailText ? `${message}: ${detailText}` : message,
      res.status,
      envelope?.code,
      envelope ?? undefined,
    );
  }

  // 2xx 成功契约（#619）：拒绝损坏的伪成功，保留合法对象/数组与核实过的空响应。
  if (parseFailed) throw invalidResponseError(path, res.status);
  if (parsed === null) {
    // 空正文或字面 "null"：未经登记的端点一律协议错误（当前登记集为空）。
    const routeKey = `${method} ${path.split("?")[0]}`;
    if (!LEGAL_EMPTY_2XX.has(routeKey)) throw invalidResponseError(path, res.status);
    if (method !== "GET" && path.startsWith("/api/admin/")) markAdminWrite();
    return undefined as T;
  }
  // #619：管理 JSON 对象面只接受普通对象信封；数组/标量/null/空体/坏 JSON 均为损坏 2xx。
  // 盘点（2026-11-29）：无真实裸数组端点（geo-profiles 返回 {ok, items}），故不设数组例外。
  if (typeof parsed !== "object" || Array.isArray(parsed)) throw invalidResponseError(path, res.status);

  if (method !== "GET" && path.startsWith("/api/admin/")) markAdminWrite();

  return parsed as T;
}

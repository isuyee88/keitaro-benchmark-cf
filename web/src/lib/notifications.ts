// web/src/lib/notifications.ts —— #541 通知中心前端契约。
// 纯函数（unread/标记/路由）可在 node 单测覆盖；fetchNotifications 是只读获取。
// 未读语义：打开面板时把当前时刻写入 localStorage 标记，比标记新的条目为未读；
// 服务端零写入（后端只 SELECT 现有信号表），满足验收「不引入新的写放大」。
import { API_INVALID_RESPONSE_CODE, ApiError } from "./api";
import { getToken } from "./auth";

export type NotificationKind = "rollup" | "postback" | "domain" | "alarm";

export interface AdminNotification {
  /** 服务端稳定去重键（如 rollup:2026-11-28T00:00:00.000Z）。 */
  id: string;
  kind: NotificationKind;
  severity: "error" | "warning";
  /** ISO UTC。 */
  at: string;
  /** 原始事实文本，标题/跳转由前端 i18n 决定。 */
  detail: string;
  entity: { type: string; id: string } | null;
}

export interface NotificationsResponse {
  ok: true;
  generatedAt: string;
  limit: number;
  items: AdminNotification[];
}

export const NOTIFICATIONS_PATH = "/api/admin/notifications";

/** 每类信号跳转的来源页（后端不返回路由，避免 API 与 SPA 路由耦合）。 */
export const NOTIFICATION_ROUTES: Record<NotificationKind, string> = {
  rollup: "/maintenance/logs",
  postback: "/maintenance/logs",
  domain: "/domains",
  alarm: "/settings/system",
};

export const NOTIFICATIONS_SEEN_KEY = "tc.notifications.seenAt";
export const NOTIFICATIONS_MUTED_KEY = "tc.notifications.mutedIds";

export interface NotificationStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** node 单测注入内存 storage；浏览器用 localStorage。 */
const defaultStorage: NotificationStorage | null =
  typeof window === "undefined" || !window.localStorage ? null : window.localStorage;

export function readSeenAt(storage: NotificationStorage | null = defaultStorage): string | null {
  const value = storage?.getItem(NOTIFICATIONS_SEEN_KEY);
  return value && Number.isFinite(Date.parse(value)) ? value : null;
}

export function writeSeenAt(nowIso: string, storage: NotificationStorage | null = defaultStorage): void {
  if (!storage) return;
  try {
    storage.setItem(NOTIFICATIONS_SEEN_KEY, nowIso);
  } catch {
    // 隐私模式等写入失败：静默，不伪造已读标记。
  }
}

/**
 * 未读条数：at 严格晚于标记的条目；无（或无效）标记视为全部未读；
 * at 无法解析的条目不计数（仍会在列表展示，由列表的宽松渲染兜底）。
 */
export function unreadCount(items: readonly AdminNotification[], seenAtIso: string | null): number {
  const seen = seenAtIso ? Date.parse(seenAtIso) : NaN;
  return items.reduce((count, item) => {
    const at = Date.parse(item.at);
    return !Number.isFinite(at) ? count : !Number.isFinite(seen) || at > seen ? count + 1 : count;
  }, 0);
}

export function readMutedIds(storage: NotificationStorage | null = defaultStorage): Set<string> {
  try {
    const raw = storage?.getItem(NOTIFICATIONS_MUTED_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? new Set(parsed.filter((x): x is string => typeof x === "string")) : new Set();
  } catch {
    return new Set();
  }
}

export function writeMutedIds(ids: ReadonlySet<string>, storage: NotificationStorage | null = defaultStorage): void {
  if (!storage) return;
  try {
    storage.setItem(NOTIFICATIONS_MUTED_KEY, JSON.stringify([...ids].slice(-100)));
  } catch {
    /* 隐私模式静默 */
  }
}

function isAdminNotification(value: unknown): value is AdminNotification {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    (v.kind === "rollup" || v.kind === "postback" || v.kind === "domain" || v.kind === "alarm") &&
    (v.severity === "error" || v.severity === "warning") &&
    typeof v.at === "string" &&
    Number.isFinite(Date.parse(v.at)) &&
    typeof v.detail === "string"
  );
}

/**
 * 只读获取通知列表。与 apiFetch 的一个有意差异：401 时**不**清 token、不跳登录——
 * 通知是壳层增强，不应让一次后台读取中断会话（会话失效仍由其它管理调用的 apiFetch 兜底）；
 * 失败统一由组件渲染「不可用」空态，不产出 console error。
 */
export async function fetchNotifications(): Promise<AdminNotification[]> {
  const token = getToken();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(NOTIFICATIONS_PATH, {
      headers: {
        accept: "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      signal: controller.signal,
    });
    const text = await res.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        // 损坏 2xx 走下方协议错误，不把坏 JSON 当成功。
      }
    }
    const envelope =
      parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as { ok?: boolean; error?: string })
        : undefined;
    if (!res.ok || envelope?.ok === false) {
      throw new ApiError(envelope?.error ?? `HTTP ${res.status}`, res.status);
    }
    const response = parsed as NotificationsResponse;
    if (!response || !Array.isArray(response.items)) {
      throw new ApiError("Invalid notifications response", res.status, API_INVALID_RESPONSE_CODE);
    }
    return response.items.filter(isAdminNotification);
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if (controller.signal.aborted) throw new ApiError("通知读取超时", 0, "timeout");
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

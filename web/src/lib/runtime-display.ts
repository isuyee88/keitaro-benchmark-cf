// runtime-display.ts —— 展示配置（币种 + 报表时区）的单次公开投影读取。
// 两个 store 此前各发一次请求，服务端两次 loadRuntimeSettings 做同一份工作；
// 合并为一次 fetch，两个 store 各取自己的字段（失败各自保持默认值）。
import { apiFetch } from "./api";

export interface RuntimeDisplay {
  currency?: string;
  timezone?: string;
  moneyDecimals?: number;
}

type RuntimeDisplayListener = (value: RuntimeDisplay) => void;

let pending: Promise<RuntimeDisplay> | null = null;
const listeners = new Set<RuntimeDisplayListener>();

/** Subscribe to subsequent `seedRuntimeDisplay` updates (e.g. `/api/admin/bootstrap` refreshing edge-inlined defaults). */
export function onRuntimeDisplaySeeded(listener: RuntimeDisplayListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** #881 Phase 3：由 /api/admin/bootstrap 预热展示配置，避免二次请求 /api/runtime/currency。 */
export function seedRuntimeDisplay(value: RuntimeDisplay): void {
  if (value.currency || value.timezone || value.moneyDecimals !== undefined) {
    pending = Promise.resolve(value);
    for (const listener of listeners) listener(value);
  }
}

/** 首次订阅时拉取一次；同一 SPA 会话内复用同一个 Promise，失败返回空对象。 */
export function loadRuntimeDisplay(): Promise<RuntimeDisplay> {
  if (!pending) {
    pending = apiFetch<RuntimeDisplay>("/api/runtime/currency", {
      cache: "no-store",
      skipAuthRedirect: true,
    }).catch(() => ({}));
  }
  return pending;
}

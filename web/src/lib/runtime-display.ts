// runtime-display.ts —— 展示配置（币种 + 报表时区）的单次公开投影读取。
// 两个 store 此前各发一次请求，服务端两次 loadRuntimeSettings 做同一份工作；
// 合并为一次 fetch，两个 store 各取自己的字段（失败各自保持默认值）。
export interface RuntimeDisplay {
  currency?: string;
  timezone?: string;
}

let pending: Promise<RuntimeDisplay> | null = null;

/** 首次订阅时拉取一次；同一 SPA 会话内复用同一个 Promise，失败返回空对象。 */
export function loadRuntimeDisplay(): Promise<RuntimeDisplay> {
  if (!pending) {
    pending = fetch("/api/runtime/currency", { cache: "no-store" })
      .then(async (res) => (res.ok ? ((await res.json()) as RuntimeDisplay) : {}))
      .catch(() => ({}));
  }
  return pending;
}

// display-currency.ts —— 报表展示币种（Settings → Main）的最小外部 store。
// 独立成模块：只有报表/列表等懒加载 chunk import 它，entry 不承担设置读取与 store 代码。
import { useSyncExternalStore } from "react";

import { loadRuntimeDisplay } from "./runtime-display";

let displayCurrency = "USD";
const listeners = new Set<() => void>();
let loadStarted = false;

/** 首次订阅时静默拉取公开展示投影；失败保持 USD，不清 token、不跳登录。 */
function ensureLoaded(): void {
  if (loadStarted) return;
  loadStarted = true;
  void loadRuntimeDisplay().then((data) => setDisplayCurrency(data.currency));
}

export function setDisplayCurrency(code: string | null | undefined): void {
  const next = (code || "").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(next) || next === displayCurrency) return;
  displayCurrency = next;
  for (const listener of listeners) listener();
}

export function getDisplayCurrency(): string {
  return displayCurrency;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 订阅币种变化：调用 fmtMoney 的组件用它触发重渲染（模块级变量不会自动穿透路由子树）。 */
export function useDisplayCurrency(): string {
  ensureLoaded();
  return useSyncExternalStore(subscribe, getDisplayCurrency, getDisplayCurrency);
}

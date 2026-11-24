// display-timezone.ts —— 报表时区（Settings → Main）的最小外部 store，与 display-currency 同型。
// #463：图表小时/日期轴此前直接切 ISO 字符串（UTC），与所选「今天」区间错开 8 小时，
// 看起来像 X 轴塌缩；改为按报表时区格式化。
import { useSyncExternalStore } from "react";

import { loadRuntimeDisplay } from "./runtime-display";

let displayTimezone = "UTC";
const listeners = new Set<() => void>();
let loadStarted = false;

function ensureLoaded(): void {
  if (loadStarted) return;
  loadStarted = true;
  // 与 display-currency 共用一次读取；失败保持 UTC。
  void loadRuntimeDisplay().then((data) => setDisplayTimezone(data.timezone));
}

export function setDisplayTimezone(zone: string | null | undefined): void {
  const next = (zone || "").trim();
  if (!next || next === displayTimezone) return;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: next });
  } catch {
    return; // 非法 IANA 名保持原值
  }
  displayTimezone = next;
  for (const listener of listeners) listener();
}

export function getDisplayTimezone(): string {
  return displayTimezone;
}

export function useDisplayTimezone(): string {
  return useSyncExternalStore(
    (cb) => {
      ensureLoaded();
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    getDisplayTimezone,
    getDisplayTimezone,
  );
}

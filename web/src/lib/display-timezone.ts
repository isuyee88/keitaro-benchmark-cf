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

/** IANA 时区当前相对 UTC 的分钟偏移；非法区名返回 null。 */
export function utcOffsetMinutes(zone: string, now: number = Date.now()): number | null {
  let formatter;
  try {
    formatter = new Intl.DateTimeFormat("en", {
      timeZone: zone,
      hour12: false,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return null;
  }
  const parts = formatter.formatToParts(new Date(now));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return Math.round((asUtc - Math.floor(now / 1000) * 1000) / 60_000);
}

/** 「UTC+8 / UTC-5:30」样式的偏移显示；非法区名返回 null。 */
export function utcOffsetLabel(zone: string, now?: number): string | null {
  const m = utcOffsetMinutes(zone, now);
  if (m == null) return null;
  const sign = m < 0 ? "-" : "+";
  const abs = Math.abs(m);
  const h = Math.floor(abs / 60);
  const min = abs % 60;
  return `UTC${sign}${h}${min ? ":" + String(min).padStart(2, "0") : ""}`;
}

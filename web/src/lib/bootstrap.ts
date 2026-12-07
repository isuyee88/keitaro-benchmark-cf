// #881 Phase 3：管理端单接口边缘首屏预取（/api/admin/bootstrap），预热 currency/timezone 与 customMetrics，
// 若远端或 E2E 桩未提供该端点，静默回退原有独立请求，零破坏。
import { getToken } from "./auth";
import { queryClient } from "./query";
import { seedRuntimeDisplay } from "./runtime-display";
import type { RuntimeMetric } from "./custom-metrics";

export interface BootstrapPayload {
  ok: boolean;
  currency?: string;
  timezone?: string;
  moneyDecimals?: number;
  customMetrics?: RuntimeMetric[];
}

let warmedToken: string | null = null;

/** #979(S5)：同步消费 Worker 边缘内联的公开展示配置（currency/timezone/moneyDecimals），首帧即生效、零额外网络请求。 */
export function hydrateEdgeBootstrap(): boolean {
  if (typeof document === "undefined") return false;
  const el = document.getElementById("__TC_BOOTSTRAP__");
  if (!el?.textContent) return false;
  try {
    const parsed = JSON.parse(el.textContent) as { currency?: string; timezone?: string; moneyDecimals?: number };
    if (parsed && (parsed.currency || parsed.timezone || parsed.moneyDecimals !== undefined)) {
      seedRuntimeDisplay({ currency: parsed.currency, timezone: parsed.timezone, moneyDecimals: parsed.moneyDecimals });
      return true;
    }
  } catch {
    /* 忽略异常 JSON */
  }
  return false;
}

export async function warmAdminBootstrap(): Promise<void> {
  hydrateEdgeBootstrap();
  const token = getToken();
  if (!token || warmedToken === token) return;
  warmedToken = token;
  try {
    const res = await fetch("/api/admin/bootstrap", {
      cache: "no-store",
      headers: { authorization: `Bearer ${token}` },
    });
    if (!res.ok) return;
    const data = (await res.json()) as BootstrapPayload;
    if (!data?.ok) return;
    seedRuntimeDisplay({ currency: data.currency, timezone: data.timezone, moneyDecimals: data.moneyDecimals });
    if (Array.isArray(data.customMetrics)) {
      queryClient.setQueryData(["custom-metrics"], data.customMetrics);
    }
  } catch {
    // 预热失败不阻断既有独立查询回退
  }
}

export function resetBootstrapWarmup(): void {
  warmedToken = null;
}
